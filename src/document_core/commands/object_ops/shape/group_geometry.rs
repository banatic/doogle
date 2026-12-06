//! 묶음 경계와 자식 저장 행렬이 함께 사용하는 원본 → 현재 프레임 변환.

use crate::model::shape::ShapeObject;

/// 최상위 도형의 표시 중심은 유지하고, 저장 프레임만 회전 후 외곽 크기로 맞춘다.
/// 원본 꼭짓점과 current 크기는 회전 전 로컬 좌표계이므로 변경하지 않는다.
pub(super) fn refresh_top_level_frame(shape: &mut ShapeObject) {
    use crate::model::shape::{HorzAlign, VertAlign};

    let sa = shape.shape_attr();
    let (w, h) = (sa.current_width, sa.current_height);
    let (bw, bh) =
        crate::document_core::DocumentCore::picture_rotated_bounds(w, h, sa.rotation_angle);
    if w == 0 || h == 0 {
        return;
    }
    let common = shape.common_mut();
    // 가운데 정렬은 프레임 크기 변화가 이미 정렬 원점에 반영된다.
    if common.horz_align != HorzAlign::Center {
        let delta = (i64::from(common.width) - i64::from(bw)) / 2;
        common.horizontal_offset =
            (i64::from(common.horizontal_offset as i32) + delta) as i32 as u32;
    }
    if common.vert_align != VertAlign::Center {
        let delta = (i64::from(common.height) - i64::from(bh)) / 2;
        common.vertical_offset = (i64::from(common.vertical_offset as i32) + delta) as i32 as u32;
    }
    common.width = bw;
    common.height = bh;
    let sa = shape.shape_attr_mut();
    sa.rotation_center.x = (bw / 2) as i32;
    sa.rotation_center.y = (bh / 2) as i32;
}

/// 크기·회전·대칭 변경에서만 캐시를 비우며, 위치 이동은 원본 로컬 행렬을 보존한다.
pub(super) fn finish_top_level_edit(
    shape: &mut ShapeObject,
    before: (u32, u32, u32, u32, u32, u32, i16, bool, bool),
) {
    if matches!(shape, ShapeObject::Group(_)) {
        return;
    }
    if shape.shape_attr().rotation_angle != before.6 {
        refresh_top_level_frame(shape);
    }
    // 다각형은 공통 affine 편집기가 원본 행렬의 잔여 변환을 보존한다.
    // 먼저 행렬을 초기화하면 원본의 skew·이동을 복구할 수 없다.
    if matches!(shape, ShapeObject::Polygon(_)) {
        return;
    }
    let after =
        super::super::common::shape_transform_fingerprint(shape.common(), shape.shape_attr());
    // common offset은 문단/셀의 앵커 이동이다. 로컬 행렬의 이동·배율까지 지우면
    // 도형이 다른 위치로 뛰고, offset만 되돌리는 Undo로 원래 기하를 복원할 수 없다.
    let geometry =
        |f: (u32, u32, u32, u32, u32, u32, i16, bool, bool)| (f.0, f.1, f.4, f.5, f.6, f.7, f.8);
    if geometry(after) != geometry(before) {
        let sa = shape.shape_attr_mut();
        sa.raw_rendering.clear();
        sa.render_tx = 0.0;
        sa.render_ty = 0.0;
        sa.render_sx = 1.0;
        sa.render_sy = 1.0;
        sa.render_b = 0.0;
        sa.render_c = 0.0;
    }
}

pub(super) struct Placement {
    pub translation: (f64, f64),
    pub scale: [f64; 6],
    pub rotation: [f64; 6],
    original_size: (f64, f64),
}

impl Placement {
    pub(super) fn bounds(&self) -> (f64, f64, f64, f64) {
        let (w, h) = self.original_size;
        let [sx, _, _, _, sy, _] = self.scale;
        let [a, b, _, c, d, _] = self.rotation;
        [(0.0, 0.0), (w, 0.0), (w, h), (0.0, h)]
            .into_iter()
            .map(|(x, y)| {
                (
                    a * sx * x + b * sy * y + self.translation.0,
                    c * sx * x + d * sy * y + self.translation.1,
                )
            })
            .fold(
                (
                    f64::INFINITY,
                    f64::INFINITY,
                    f64::NEG_INFINITY,
                    f64::NEG_INFINITY,
                ),
                |(left, top, right, bottom), (x, y)| {
                    (left.min(x), top.min(y), right.max(x), bottom.max(y))
                },
            )
    }
}

/// 최상위 프레임 중심을 유지하며 원본 좌표에 크기·대칭·회전을 차례로 적용한다.
pub(super) fn placement(child: &ShapeObject, x: f64, y: f64) -> Placement {
    placement_from_attributes(child.common(), child.shape_attr(), x, y)
}

fn placement_from_attributes(
    common: &crate::model::shape::CommonObjAttr,
    sa: &crate::model::shape::ShapeComponentAttr,
    x: f64,
    y: f64,
) -> Placement {
    let (frame_w, frame_h) = (common.width as f64, common.height as f64);
    let positive = |value: u32, fallback: f64| if value > 0 { value as f64 } else { fallback };
    let cur_w = positive(sa.current_width, frame_w);
    let cur_h = positive(sa.current_height, frame_h);
    let original_w = positive(sa.original_width, cur_w);
    let original_h = positive(sa.original_height, cur_h);
    // 수평·수직 선의 길이가 없는 축은 단위 배율로 보존한다.
    let scale_x = if original_w > 0.0 {
        cur_w / original_w
    } else {
        1.0
    };
    let scale_y = if original_h > 0.0 {
        cur_h / original_h
    } else {
        1.0
    };
    let fx = if sa.horz_flip { -1.0 } else { 1.0 };
    let fy = if sa.vert_flip { -1.0 } else { 1.0 };
    let (sin, cos) = (sa.rotation_angle as f64).to_radians().sin_cos();
    let (hx, hy) = (fx * cur_w / 2.0, fy * cur_h / 2.0);
    Placement {
        translation: (
            x + frame_w / 2.0 - (cos * hx - sin * hy),
            y + frame_h / 2.0 - (sin * hx + cos * hy),
        ),
        scale: [fx * scale_x, 0.0, 0.0, 0.0, fy * scale_y, 0.0],
        rotation: [cos, -sin, 0.0, sin, cos, 0.0],
        original_size: (original_w, original_h),
    }
}

/// 배치 프레임과 저장 행렬이 같은 변환을 소비한다.
pub(in crate::document_core::commands::object_ops) fn frame_matrix(
    common: &crate::model::shape::CommonObjAttr,
    attr: &crate::model::shape::ShapeComponentAttr,
) -> [f64; 6] {
    let placement = placement_from_attributes(common, attr, 0.0, 0.0);
    let [sx, _, _, _, sy, _] = placement.scale;
    let [a, b, _, c, d, _] = placement.rotation;
    [
        a * sx,
        b * sy,
        placement.translation.0,
        c * sx,
        d * sy,
        placement.translation.1,
    ]
}

/// [doogle] 묶음 회전·대칭. 자식 저장 행렬은 최상위 묶음 로컬 좌표(틀 왼쪽 위 원점)로 이미 합성돼 있어
/// 렌더러는 묶음 자신의 회전·대칭 속성을 쓰지 않는다 — 그래서 속성만 바꾸면 화면이 그대로였다.
/// 바뀐 만큼의 변환(대칭은 틀 축 기준, 회전은 틀 중심 기준)을 모든 자손 행렬 앞에 합성하고, 회전이면
/// 중심을 지킨 채 틀을 회전 외곽 크기로 맞춘다. 되돌리기는 같은 경로로 반대 변환을 건다.
/// 반환: 실제로 바꿨는지.
pub(in crate::document_core::commands::object_ops) fn apply_group_orientation(
    group: &mut crate::model::shape::GroupShape,
    props_json: &str,
) -> bool {
    use crate::document_core::helpers::{json_bool, json_i32};
    use crate::model::shape::{HorzAlign, VertAlign};

    fn compose(a: &[f64; 6], b: &[f64; 6]) -> [f64; 6] {
        [
            a[0] * b[0] + a[1] * b[3],
            a[0] * b[1] + a[1] * b[4],
            a[0] * b[2] + a[1] * b[5] + a[2],
            a[3] * b[0] + a[4] * b[3],
            a[3] * b[1] + a[4] * b[4],
            a[3] * b[2] + a[4] * b[5] + a[5],
        ]
    }
    fn apply(children: &mut [ShapeObject], m: &[f64; 6]) {
        for child in children {
            let sa = child.shape_attr_mut();
            let cur = [
                sa.render_sx,
                sa.render_b,
                sa.render_tx,
                sa.render_c,
                sa.render_sy,
                sa.render_ty,
            ];
            let n = compose(m, &cur);
            sa.render_sx = n[0];
            sa.render_b = n[1];
            sa.render_tx = n[2];
            sa.render_c = n[3];
            sa.render_sy = n[4];
            sa.render_ty = n[5];
            sa.raw_rendering = crate::serializer::control::serialize_affine_rendering(sa);
            if let ShapeObject::Group(g) = child {
                apply(&mut g.children, m);
            }
        }
    }

    let mut changed = false;
    let (w, h) = (group.common.width as f64, group.common.height as f64);
    if let Some(v) = json_bool(props_json, "horzFlip").filter(|&v| v != group.shape_attr.horz_flip) {
        apply(&mut group.children, &[-1.0, 0.0, w, 0.0, 1.0, 0.0]);
        let sa = &mut group.shape_attr;
        sa.horz_flip = v;
        if v { sa.flip |= 1 } else { sa.flip &= !1 }
        changed = true;
    }
    if let Some(v) = json_bool(props_json, "vertFlip").filter(|&v| v != group.shape_attr.vert_flip) {
        apply(&mut group.children, &[1.0, 0.0, 0.0, 0.0, -1.0, h]);
        let sa = &mut group.shape_attr;
        sa.vert_flip = v;
        if v { sa.flip |= 2 } else { sa.flip &= !2 }
        changed = true;
    }
    if let Some(r) = json_i32(props_json, "rotationAngle")
        .map(|v| v as i16)
        .filter(|&r| r != group.shape_attr.rotation_angle)
    {
        let delta = f64::from(r) - f64::from(group.shape_attr.rotation_angle);
        let (sin, cos) = delta.to_radians().sin_cos();
        // 90° 배수는 부동소수 찌꺼기 없이 정확히
        let snap = |v: f64| if (v - v.round()).abs() < 1e-9 { v.round() } else { v };
        let (sin, cos) = (snap(sin), snap(cos));
        let w2 = (w * cos.abs() + h * sin.abs()).round();
        let h2 = (w * sin.abs() + h * cos.abs()).round();
        let (cx, cy) = (w / 2.0, h / 2.0);
        let (cx2, cy2) = (w2 / 2.0, h2 / 2.0);
        apply(
            &mut group.children,
            &[cos, -sin, cx2 - (cos * cx - sin * cy), sin, cos, cy2 - (sin * cx + cos * cy)],
        );
        let common = &mut group.common;
        if common.horz_align != HorzAlign::Center {
            let delta = ((w - w2) / 2.0).round() as i64;
            common.horizontal_offset = (i64::from(common.horizontal_offset as i32) + delta) as i32 as u32;
        }
        if common.vert_align != VertAlign::Center {
            let delta = ((h - h2) / 2.0).round() as i64;
            common.vertical_offset = (i64::from(common.vertical_offset as i32) + delta) as i32 as u32;
        }
        common.width = w2 as u32;
        common.height = h2 as u32;
        let sa = &mut group.shape_attr;
        // current/original 은 회전 전 크기로 둔다 — 일반 도형과 같이 틀(common)만 회전 외곽 크기다.
        sa.rotation_angle = r;
        changed = true;
    }
    if changed {
        let sa = &mut group.shape_attr;
        sa.rotation_center.x = (group.common.width / 2) as i32;
        sa.rotation_center.y = (group.common.height / 2) as i32;
        sa.raw_rendering.clear();
    }
    changed
}

/// [doogle] 묶음 속성 JSON 의 회전·대칭 — 묶음은 drawing 이 없어 공통 경로가 이 값을 내보내지 않았다.
pub(in crate::document_core::commands::object_ops) fn group_orientation_json(shape: &ShapeObject) -> String {
    if let ShapeObject::Group(g) = shape {
        let sa = &g.shape_attr;
        return format!(
            ",\"rotationAngle\":{},\"horzFlip\":{},\"vertFlip\":{}",
            sa.rotation_angle, sa.horz_flip, sa.vert_flip
        );
    }
    String::new()
}

#[cfg(test)]
mod group_orientation_tests {
    use super::apply_group_orientation;
    use crate::model::shape::{GroupShape, RectangleShape, ShapeObject};

    /// 틀 4000×2000, 자식 사각형 1000×1000 이 왼쪽 위(0,0)에 있는 묶음.
    fn group() -> GroupShape {
        let mut child = ShapeObject::Rectangle(RectangleShape::default());
        {
            let sa = child.shape_attr_mut();
            sa.original_width = 1000;
            sa.original_height = 1000;
            sa.render_sx = 1.0;
            sa.render_sy = 1.0;
        }
        let mut g = GroupShape { children: vec![child], ..Default::default() };
        g.common.width = 4000;
        g.common.height = 2000;
        g.common.horizontal_offset = 10000;
        g.common.vertical_offset = 10000;
        g
    }

    /// 자식 사각형 네 모서리의 묶음 로컬 경계.
    fn child_bounds(g: &GroupShape) -> (f64, f64, f64, f64) {
        let sa = g.children[0].shape_attr();
        let pts = [(0.0, 0.0), (1000.0, 0.0), (0.0, 1000.0), (1000.0, 1000.0)]
            .map(|(x, y)| (sa.render_sx * x + sa.render_b * y + sa.render_tx, sa.render_c * x + sa.render_sy * y + sa.render_ty));
        let xs = pts.map(|p| p.0);
        let ys = pts.map(|p| p.1);
        let min = |v: [f64; 4]| v.iter().cloned().fold(f64::INFINITY, f64::min);
        let max = |v: [f64; 4]| v.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
        (min(xs).round(), min(ys).round(), max(xs).round(), max(ys).round())
    }

    #[test]
    fn horizontal_flip_mirrors_children_in_frame_and_undoes() {
        let mut g = group();
        assert!(apply_group_orientation(&mut g, "{\"horzFlip\":true}"));
        assert!(g.shape_attr.horz_flip);
        assert_eq!(child_bounds(&g), (3000.0, 0.0, 4000.0, 1000.0), "왼쪽 위 자식이 오른쪽 위로");
        assert_eq!((g.common.width, g.common.height, g.common.horizontal_offset), (4000, 2000, 10000), "틀은 그대로");
        assert!(apply_group_orientation(&mut g, "{\"horzFlip\":false}"));
        assert_eq!(child_bounds(&g), (0.0, 0.0, 1000.0, 1000.0), "되돌리면 제자리");
        assert!(!apply_group_orientation(&mut g, "{\"horzFlip\":false}"), "같은 값은 바꾸지 않는다");
    }

    #[test]
    fn rotate_90_turns_children_about_center_and_swaps_frame() {
        let mut g = group();
        assert!(apply_group_orientation(&mut g, "{\"rotationAngle\":90}"));
        assert_eq!(g.shape_attr.rotation_angle, 90);
        assert_eq!((g.common.width, g.common.height), (2000, 4000), "틀이 회전 외곽 크기로");
        assert_eq!((g.common.horizontal_offset, g.common.vertical_offset), (11000, 9000), "중심은 그대로");
        // 시계 방향 90°: 왼쪽 위 → 오른쪽 위
        assert_eq!(child_bounds(&g), (1000.0, 0.0, 2000.0, 1000.0));
        assert!(apply_group_orientation(&mut g, "{\"rotationAngle\":0}"));
        assert_eq!((g.common.width, g.common.height, g.common.horizontal_offset, g.common.vertical_offset), (4000, 2000, 10000, 10000));
        assert_eq!(child_bounds(&g), (0.0, 0.0, 1000.0, 1000.0));
    }
}
