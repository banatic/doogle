//! [doogle] 머리말/꼬리말 안의 도형 — 넣기·속성 조회·적용·지우기.
//!
//! 한컴은 머리말 편집 중에 그린 도형을 그 머리말 문단의 개체로 넣는다(모든 쪽에 되풀이된다).
//! 종전에는 엔진 경로가 없어 화면에서 알림으로 막았다. 그림(`insert_picture_in_header_footer_native`)과
//! 같은 꼴로, 도형 조립은 본문 경로(`create_shape_control_native`)를 그대로 쓴 뒤 머리말 문단으로 옮긴다 —
//! 도형 종류·연결선·글상자 조립을 두 벌로 두지 않기 위해서다.

use crate::document_core::DocumentCore;
use crate::error::HwpError;
use crate::model::control::Control;
use crate::model::shape::ShapeObject;

impl DocumentCore {
    /// [doogle] 머리말/꼬리말 틀의 종이 좌표 원점(HWPUNIT). 렌더러는 머리말·꼬리말 안 종이·쪽 기준 개체의
    /// 오프셋을 이 틀에서 잰다(`header_footer_layout.rs` — 한/글 2024 실측 계약). 화면은 누른 자리를 종이
    /// 좌표로 주므로 넣을 때 이 원점을 빼야 끈 자리에 그려진다(빼지 않으면 쪽 여백만큼 오른쪽 아래로 밀렸다).
    pub(in crate::document_core::commands::object_ops) fn header_footer_frame_origin_hu(
        &self,
        section_idx: usize,
        is_header: bool,
    ) -> (i32, i32) {
        let Some(section) = self.document.sections.get(section_idx) else {
            return (0, 0);
        };
        let areas = crate::model::page::PageAreas::from_page_def(&section.section_def.page_def);
        let r = if is_header { areas.header_area } else { areas.footer_area };
        (r.left, r.top)
    }

    /// 머리말/꼬리말 안 내부 문단 목록(외부 문단·컨트롤로 찾는다).
    fn hf_paragraphs_mut(
        &mut self,
        section_idx: usize,
        outer_para_idx: usize,
        outer_control_idx: usize,
    ) -> Result<&mut Vec<crate::model::paragraph::Paragraph>, HwpError> {
        let section = self.document.sections.get_mut(section_idx).ok_or_else(|| {
            HwpError::RenderError(format!("구역 인덱스 {} 범위 초과", section_idx))
        })?;
        let outer = section
            .paragraphs
            .get_mut(outer_para_idx)
            .and_then(|p| p.controls.get_mut(outer_control_idx))
            .ok_or_else(|| HwpError::RenderError("머리말/꼬리말 컨트롤을 찾지 못했습니다".to_string()))?;
        match outer {
            Control::Header(h) => Ok(&mut h.paragraphs),
            Control::Footer(f) => Ok(&mut f.paragraphs),
            _ => Err(HwpError::RenderError(
                "외부 컨트롤이 머리말/꼬리말이 아닙니다".to_string(),
            )),
        }
    }

    fn hf_shape_ref(
        &self,
        section_idx: usize,
        outer_para_idx: usize,
        outer_control_idx: usize,
        inner_para_idx: usize,
        inner_control_idx: usize,
    ) -> Result<&ShapeObject, HwpError> {
        let outer = self
            .document
            .sections
            .get(section_idx)
            .and_then(|s| s.paragraphs.get(outer_para_idx))
            .and_then(|p| p.controls.get(outer_control_idx))
            .ok_or_else(|| HwpError::RenderError("머리말/꼬리말 컨트롤을 찾지 못했습니다".to_string()))?;
        let paras = match outer {
            Control::Header(h) => &h.paragraphs,
            Control::Footer(f) => &f.paragraphs,
            _ => {
                return Err(HwpError::RenderError(
                    "외부 컨트롤이 머리말/꼬리말이 아닙니다".to_string(),
                ))
            }
        };
        match paras
            .get(inner_para_idx)
            .and_then(|p| p.controls.get(inner_control_idx))
        {
            Some(Control::Shape(s)) => Ok(s.as_ref()),
            _ => Err(HwpError::RenderError(
                "지정된 내부 컨트롤이 도형이 아닙니다".to_string(),
            )),
        }
    }

    /// 머리말/꼬리말 문단에 도형을 넣는다. 인자는 `create_shape_control_native` 와 같고(오프셋은 종이 기준),
    /// 반환은 `{"ok":true,"outerParaIdx","outerControlIdx","paraIdx","controlIdx"}`.
    #[allow(clippy::too_many_arguments)]
    pub fn create_shape_in_header_footer_native(
        &mut self,
        section_idx: usize,
        is_header: bool,
        apply_to: u8,
        hf_para_idx: usize,
        char_offset: usize,
        width: u32,
        height: u32,
        horz_offset: u32,
        vert_offset: u32,
        text_wrap_str: &str,
        shape_type: &str,
        line_flip_x: bool,
        line_flip_y: bool,
        polygon_points: &[crate::model::Point],
    ) -> Result<String, HwpError> {
        let apply = crate::document_core::header_footer_apply_from_u8(apply_to);
        let (outer_para, outer_ctrl) = self
            .find_header_footer_control(section_idx, is_header, apply)
            .ok_or_else(|| {
                HwpError::RenderError(format!(
                    "{}이 존재하지 않습니다",
                    if is_header { "머리말" } else { "꼬리말" }
                ))
            })?;
        let para_count = self
            .hf_paragraphs_mut(section_idx, outer_para, outer_ctrl)?
            .len();
        if hf_para_idx >= para_count {
            return Err(HwpError::RenderError(format!(
                "머리말/꼬리말 문단 인덱스 {} 범위 초과",
                hf_para_idx
            )));
        }

        // 종이 좌표 → 머리말/꼬리말 틀 기준
        let (fx, fy) = self.header_footer_frame_origin_hu(section_idx, is_header);
        let horz_offset = (horz_offset as i32 - fx) as u32;
        let vert_offset = (vert_offset as i32 - fy) as u32;

        // 1) 본문 첫 문단 맨 앞에 조립한 뒤 꺼낸다(본문은 지우기로 원래대로 돌아간다).
        let made = self.create_shape_control_native(
            section_idx,
            0,
            0,
            width,
            height,
            horz_offset,
            vert_offset,
            false,
            text_wrap_str,
            shape_type,
            line_flip_x,
            line_flip_y,
            polygon_points,
        )?;
        let body_para = crate::document_core::helpers::json_u32(&made, "paraIdx").unwrap_or(0) as usize;
        let body_ctrl = crate::document_core::helpers::json_u32(&made, "controlIdx")
            .ok_or_else(|| HwpError::RenderError("도형 조립 결과에 controlIdx 가 없습니다".to_string()))?
            as usize;
        let shape = match self.document.sections[section_idx].paragraphs[body_para]
            .controls
            .get(body_ctrl)
        {
            Some(Control::Shape(s)) => s.clone(),
            _ => return Err(HwpError::RenderError("조립한 도형을 찾지 못했습니다".to_string())),
        };
        self.delete_shape_control_native(section_idx, body_para, body_ctrl)?;

        // 2) 머리말/꼬리말 문단에 넣는다 — 그림 넣기와 같은 꼴.
        self.document.sections[section_idx].raw_stream = None;
        let paragraphs = self.hf_paragraphs_mut(section_idx, outer_para, outer_ctrl)?;
        let parent = &mut paragraphs[hf_para_idx];
        let new_ctrl_idx = Self::control_insert_index(parent, char_offset);
        parent.align_ctrl_data_records();
        parent.controls.insert(new_ctrl_idx, Control::Shape(shape));
        parent.ctrl_data_records.insert(new_ctrl_idx, None);
        Self::leave_coordinate_trace(parent, new_ctrl_idx, char_offset);

        self.reflow_hf_paragraph(section_idx, is_header, apply_to, hf_para_idx);
        self.mark_section_dirty(section_idx);
        self.paginate_if_needed();
        self.invalidate_page_tree_cache();
        Ok(crate::document_core::helpers::json_ok_with(&format!(
            "\"outerParaIdx\":{},\"outerControlIdx\":{},\"paraIdx\":{},\"controlIdx\":{}",
            outer_para, outer_ctrl, hf_para_idx, new_ctrl_idx
        )))
    }

    /// 머리말/꼬리말 안 도형의 속성(본문 `getShapeProperties` 와 같은 JSON).
    pub fn get_header_footer_shape_properties_native(
        &self,
        section_idx: usize,
        outer_para_idx: usize,
        outer_control_idx: usize,
        inner_para_idx: usize,
        inner_control_idx: usize,
    ) -> Result<String, HwpError> {
        let shape = self.hf_shape_ref(
            section_idx,
            outer_para_idx,
            outer_control_idx,
            inner_para_idx,
            inner_control_idx,
        )?;
        Self::format_shape_props_inner(shape)
    }

    /// 머리말/꼬리말 안 도형에 속성을 적용한다(본문 `setShapeProperties` 와 같은 키).
    pub fn set_header_footer_shape_properties_native(
        &mut self,
        section_idx: usize,
        outer_para_idx: usize,
        outer_control_idx: usize,
        inner_para_idx: usize,
        inner_control_idx: usize,
        props_json: &str,
    ) -> Result<String, HwpError> {
        {
            let paras = self.hf_paragraphs_mut(section_idx, outer_para_idx, outer_control_idx)?;
            let shape = match paras
                .get_mut(inner_para_idx)
                .and_then(|p| p.controls.get_mut(inner_control_idx))
            {
                Some(Control::Shape(s)) => s.as_mut(),
                _ => {
                    return Err(HwpError::RenderError(
                        "지정된 내부 컨트롤이 도형이 아닙니다".to_string(),
                    ))
                }
            };
            Self::apply_shape_props_inner(shape, props_json);
        }
        self.document.sections[section_idx].raw_stream = None;
        self.recompose_section(section_idx);
        self.paginate_if_needed();
        self.invalidate_page_tree_cache();
        Ok("{\"ok\":true}".to_string())
    }

    /// 머리말/꼬리말 안 도형을 지운다 — 내부 문단의 개체 자리(8칸)도 함께 걷는다.
    pub fn delete_header_footer_shape_control_native(
        &mut self,
        section_idx: usize,
        outer_para_idx: usize,
        outer_control_idx: usize,
        inner_para_idx: usize,
        inner_control_idx: usize,
    ) -> Result<String, HwpError> {
        self.hf_shape_ref(
            section_idx,
            outer_para_idx,
            outer_control_idx,
            inner_para_idx,
            inner_control_idx,
        )?;
        {
            // styles 와 문서를 따로 빌린다(줄 높이를 글 기준으로 다시 세운다 — 본문 지우기와 같은 꼴).
            let styles = &self.styles;
            let dpi = self.dpi;
            let para = match &mut self.document.sections[section_idx].paragraphs[outer_para_idx]
                .controls[outer_control_idx]
            {
                Control::Header(h) => &mut h.paragraphs[inner_para_idx],
                Control::Footer(f) => &mut f.paragraphs[inner_para_idx],
                _ => unreachable!("hf_shape_ref 가 확인했다"),
            };
            para.remove_control(inner_control_idx);
            Self::reflow_paragraph_line_segs_after_control_delete(para, styles, dpi);
        }
        self.document.sections[section_idx].raw_stream = None;
        self.recompose_section(section_idx);
        self.mark_section_dirty(section_idx);
        self.paginate_if_needed();
        self.invalidate_page_tree_cache();
        Ok("{\"ok\":true}".to_string())
    }
}

#[cfg(test)]
mod tests {
    use crate::document_core::DocumentCore;
    use crate::model::control::Control;

    fn header_shape_count(core: &DocumentCore) -> usize {
        core.document.sections[0]
            .paragraphs
            .iter()
            .flat_map(|p| p.controls.iter())
            .map(|c| match c {
                Control::Header(h) => h
                    .paragraphs
                    .iter()
                    .flat_map(|p| p.controls.iter())
                    .filter(|c| matches!(c, Control::Shape(_)))
                    .count(),
                _ => 0,
            })
            .sum()
    }

    fn body_shape_count(core: &DocumentCore) -> usize {
        core.document.sections[0]
            .paragraphs
            .iter()
            .flat_map(|p| p.controls.iter())
            .filter(|c| matches!(c, Control::Shape(_)))
            .count()
    }

    #[test]
    fn header_shape_create_props_delete() {
        let mut core = DocumentCore::new_empty();
        core.create_blank_document_native().unwrap();
        core.create_header_footer_native(0, true, 0).unwrap();
        let body_text_before = core.document.sections[0].paragraphs[0].text.clone();

        let (fx, fy) = core.header_footer_frame_origin_hu(0, true);
        let r = core
            .create_shape_in_header_footer_native(
                0, true, 0, 0, 0, 3000, 2000, (fx + 6000) as u32, (fy + 3000) as u32, "InFrontOfText",
                "rectangle", false, false, &[],
            )
            .unwrap();
        assert_eq!(header_shape_count(&core), 1, "머리말에 도형이 들어가야 한다: {r}");
        assert_eq!(body_shape_count(&core), 0, "본문에는 남지 않는다");
        assert_eq!(core.document.sections[0].paragraphs[0].text, body_text_before, "본문 글 그대로");

        let j = |k: &str| crate::document_core::helpers::json_u32(&r, k).unwrap() as usize;
        let (op, oc, ip, ic) = (j("outerParaIdx"), j("outerControlIdx"), j("paraIdx"), j("controlIdx"));
        let props = core.get_header_footer_shape_properties_native(0, op, oc, ip, ic).unwrap();
        assert_eq!(crate::document_core::helpers::json_u32(&props, "horzOffset"), Some(6000), "{props}");
        core.set_header_footer_shape_properties_native(0, op, oc, ip, ic, "{\"horzOffset\":7000}")
            .unwrap();
        let props = core.get_header_footer_shape_properties_native(0, op, oc, ip, ic).unwrap();
        assert_eq!(crate::document_core::helpers::json_u32(&props, "horzOffset"), Some(7000));

        core.delete_header_footer_shape_control_native(0, op, oc, ip, ic).unwrap();
        assert_eq!(header_shape_count(&core), 0);
    }
}
