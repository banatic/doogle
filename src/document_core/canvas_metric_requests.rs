//! Bounded source-side preparation. No font I/O and no paint-time document scan.
use super::DocumentCore;
use crate::model::{control::Control, paragraph::Paragraph, shape::ShapeObject};
use crate::renderer::{
    canvas_text_font::CanvasTextFont,
    composer::compose_paragraph_for_metric_requests,
    layout::{resolved_to_text_style, trace_char_width_decisions},
    supplemental_metrics::{
        accepts_prepared_glyph_advance, MetricContext, MetricError, SupplementalMetric,
        MAX_SUPPLEMENTAL_ENTRIES, MAX_SUPPLEMENTAL_KEY_BYTES,
    },
    TextStyle,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::hash::{Hash, Hasher};
use std::sync::Arc;
use unicode_segmentation::UnicodeSegmentation;

#[derive(Debug, Clone, Serialize)]
pub struct CanvasMetricRequest {
    pub key: String,
    pub cluster: String,
    pub font: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasMetricBatch {
    pub revision: u64,
    pub requests: Vec<CanvasMetricRequest>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CanvasMetricReply {
    pub key: String,
    pub cluster: String,
    pub font: String,
    pub resolved_font: String,
    pub measured_advance_px: f64,
}

pub(super) struct PendingCanvasRequests {
    context: MetricContext,
    revision: u64,
    source: (u64, Vec<u64>, u64),
    entries: BTreeMap<String, (CanvasMetricRequest, TextStyle)>,
}

/// [doogle] 글 조각(run) 하나의 요청 목록. 글과 스타일이 **같을 때만** 다시 쓴다.
struct MemoRun {
    text: Box<str>,
    style: TextStyle,
    requests: Arc<[CanvasMetricRequest]>,
    used: u64,
}

/// [doogle] 글 조각 단위 보관소.
///
/// 수집은 편집마다 불리는데, 문서의 모든 글자에 대해 폭의 출처를 다시 판정한다(77쪽 문서에서 수십 ms,
/// 110쪽 문서의 WASM 에서는 글자 하나 칠 때마다 0.4~0.5초). 글 조각의 요청 목록은 그 글과 해소된
/// 스타일(`TextStyle`)만으로 정해지므로, 둘이 지난번과 같으면 판정을 건너뛴다.
///
/// - 해시는 찾는 데만 쓴다. 다시 쓸지는 글(`==`)과 스타일(`TextStyle: PartialEq`)의 값 비교로 정한다 —
///   문단 조판과 스타일 해소는 매번 새로 하므로, 문서나 스타일이 어떻게 바뀌었는지 따로 추적하지 않는다.
/// - 보관소는 Canvas 측정 세션에 있어 글꼴 세대나 문서가 바뀌면(세션이 새로 생기면) 함께 사라진다.
/// - 한도(작업량·깊이·항목 수·바이트)는 종전과 같은 자리에서 같은 식으로 센다. 오류가 나면 보관소 없는
///   종전 경로로 다시 수집해, 어떤 오류가 나는지도 종전과 같다.
#[derive(Default)]
pub(super) struct RunMemo {
    runs: HashMap<u64, Vec<MemoRun>>,
    text_bytes: usize,
    round: u64,
    /// 직전 수집에서 (보관소에서 꺼낸 글 조각 수, 새로 판정한 글 조각 수).
    pub(super) last: (usize, usize),
}

/// 보관하는 글의 상한. 넘치는 글 조각은 보관하지 않고 매번 새로 판정한다.
const MAX_MEMO_TEXT_BYTES: usize = 32 * 1024 * 1024;

impl RunMemo {
    fn begin(&mut self) {
        self.round = self.round.wrapping_add(1);
        self.last = (0, 0);
    }

    /// 이번 수집에서 쓰이지 않은 글 조각은 문서에 더는 없다.
    fn finish(&mut self) {
        let round = self.round;
        let mut bytes = 0;
        self.runs.retain(|_, bucket| {
            bucket.retain(|held| held.used == round);
            bytes += bucket.iter().map(|held| held.text.len()).sum::<usize>();
            !bucket.is_empty()
        });
        self.text_bytes = bytes;
    }

    fn requests(
        &mut self,
        text: &str,
        style: &TextStyle,
    ) -> Result<Arc<[CanvasMetricRequest]>, MetricError> {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        text.hash(&mut hasher);
        style.font_family.hash(&mut hasher);
        let bucket = self.runs.entry(hasher.finish()).or_default();
        if let Some(held) = bucket
            .iter_mut()
            .find(|held| *held.text == *text && held.style == *style)
        {
            held.used = self.round;
            self.last.0 += 1;
            return Ok(Arc::clone(&held.requests));
        }
        let mut found: Vec<CanvasMetricRequest> = Vec::new();
        run_requests(text, style, |request| {
            if !found.iter().any(|held| held.key == request.key) {
                found.push(request);
            }
            Ok(())
        })?;
        let requests: Arc<[CanvasMetricRequest]> = found.into();
        self.last.1 += 1;
        if self.text_bytes + text.len() <= MAX_MEMO_TEXT_BYTES {
            self.text_bytes += text.len();
            bucket.push(MemoRun {
                text: text.into(),
                style: style.clone(),
                requests: Arc::clone(&requests),
                used: self.round,
            });
        }
        Ok(requests)
    }
}

/// 글 조각 하나에서 Canvas 로 재야 하는 글자마다 `sink` 를 부른다(같은 열쇠가 여러 번 나올 수 있다).
fn run_requests(
    text: &str,
    style: &TextStyle,
    mut sink: impl FnMut(CanvasMetricRequest) -> Result<(), MetricError>,
) -> Result<(), MetricError> {
    let decisions = trace_char_width_decisions(text, style);
    let mut index = 0;
    for cluster in text.graphemes(true) {
        let count = cluster.chars().count();
        let decision = &decisions[index];
        index += count;
        let ch = cluster.chars().next().unwrap();
        if count != 1
            || !accepts_prepared_glyph_advance(decision.width_source)
            || decision.dash_leader
            || ch.is_whitespace()
            || ch.is_control()
            || crate::renderer::enclosed_pua(ch).is_some()
        {
            continue;
        }
        let font = CanvasTextFont::for_positioned_text(style, 0.0)
            .descriptor()
            .to_owned();
        // Validate the same style/scalar/descriptor contract before exposing a request.
        let metric =
            SupplementalMetric::from_canvas_measurement(style, cluster, &font, font.clone(), 0.0)?;
        sink(CanvasMetricRequest {
            key: metric.request_key(),
            cluster: cluster.into(),
            font,
        })?;
    }
    Ok(())
}

struct Collector<'a> {
    core: &'a DocumentCore,
    entries: BTreeMap<String, (CanvasMetricRequest, TextStyle)>,
    work: usize,
    bytes: usize,
    /// [doogle] 없으면 종전처럼 글자마다 새로 판정한다.
    memo: Option<&'a mut RunMemo>,
}
impl Collector<'_> {
    /// 요청 하나를 받아들인다 — 이미 있는 열쇠는 넘기고, 한도를 넘으면 멈춘다.
    fn admit(&mut self, request: CanvasMetricRequest, style: &TextStyle) -> Result<(), MetricError> {
        if self.entries.contains_key(&request.key) {
            return Ok(());
        }
        self.bytes = self.bytes.saturating_add(
            request.key.len() + request.font.len() + request.cluster.len() + style.font_family.len(),
        );
        if self.entries.len() >= MAX_SUPPLEMENTAL_ENTRIES || self.bytes > MAX_SUPPLEMENTAL_KEY_BYTES
        {
            return Err(MetricError::LimitExceeded);
        }
        self.entries
            .insert(request.key.clone(), (request, style.clone()));
        Ok(())
    }
    fn budget(&mut self, work: usize, depth: usize) -> Result<(), MetricError> {
        self.work = self.work.saturating_add(work);
        if self.work > 4 * 1024 * 1024 || depth > 128 {
            return Err(MetricError::LimitExceeded);
        }
        Ok(())
    }
    fn paragraphs(&mut self, paragraphs: &[Paragraph], depth: usize) -> Result<(), MetricError> {
        for para in paragraphs {
            self.budget(1 + para.text.len() + para.controls.len(), depth)?;
            for line in compose_paragraph_for_metric_requests(para).lines {
                for run in line.runs {
                    // Markers/overlap have their own paint contracts, not ordinary text.
                    if run.footnote_marker.is_some()
                        || run.char_overlap.is_some()
                        || run.display_text.is_some()
                        || run.supplemental_metrics_blocked
                    {
                        continue;
                    }
                    let mut style = run.text_style(&self.core.styles);
                    style.supplemental_metrics = None;
                    match self.memo.as_deref_mut() {
                        Some(memo) => {
                            for request in memo.requests(&run.text, &style)?.iter() {
                                self.admit(request.clone(), &style)?;
                            }
                        }
                        None => run_requests(&run.text, &style, |request| {
                            self.admit(request, &style)
                        })?,
                    }
                }
            }
            for control in &para.controls {
                match control {
                    Control::Table(t) => {
                        if let Some(c) = &t.caption {
                            self.paragraphs(&c.paragraphs, depth + 1)?;
                        }
                        for cell in &t.cells {
                            self.paragraphs(&cell.paragraphs, depth + 1)?;
                        }
                    }
                    Control::Shape(s) => self.shape(s, depth + 1)?,
                    Control::Picture(p) => {
                        if let Some(c) = &p.caption {
                            self.paragraphs(&c.paragraphs, depth + 1)?;
                        }
                    }
                    Control::Header(h) => self.paragraphs(&h.paragraphs, depth + 1)?,
                    Control::Footer(h) => self.paragraphs(&h.paragraphs, depth + 1)?,
                    Control::Footnote(n) => self.paragraphs(&n.paragraphs, depth + 1)?,
                    Control::Endnote(n) => self.paragraphs(&n.paragraphs, depth + 1)?,
                    Control::HiddenComment(c) => self.paragraphs(&c.paragraphs, depth + 1)?,
                    Control::Field(f) => self.paragraphs(&f.memo_paragraphs, depth + 1)?,
                    _ => {}
                }
            }
        }
        Ok(())
    }
    fn shape(&mut self, shape: &ShapeObject, depth: usize) -> Result<(), MetricError> {
        self.budget(1, depth)?;
        if let Some(drawing) = shape.drawing() {
            if let Some(t) = &drawing.text_box {
                self.paragraphs(&t.paragraphs, depth + 1)?;
            }
            if let Some(c) = &drawing.caption {
                self.paragraphs(&c.paragraphs, depth + 1)?;
            }
        }
        match shape {
            ShapeObject::Group(g) => {
                if let Some(c) = &g.caption {
                    self.paragraphs(&c.paragraphs, depth + 1)?;
                }
                for child in &g.children {
                    self.shape(child, depth + 1)?;
                }
            }
            ShapeObject::Picture(p) => {
                if let Some(c) = &p.caption {
                    self.paragraphs(&c.paragraphs, depth + 1)?;
                }
            }
            _ => {}
        }
        Ok(())
    }
}

impl DocumentCore {
    /// Collect once per settled document revision, outside layout/paint.
    pub fn collect_canvas_metric_requests(
        &mut self,
        context: MetricContext,
    ) -> Result<CanvasMetricBatch, MetricError> {
        self.begin_canvas_metric_session(context)?;
        let mut memo = std::mem::take(&mut self.canvas_metrics.as_mut().unwrap().run_memo);
        memo.begin();
        let collected = self.collect_requests(Some(&mut memo));
        match collected {
            Ok(_) => memo.finish(),
            Err(_) => memo = RunMemo::default(),
        }
        self.canvas_metrics.as_mut().unwrap().run_memo = memo;
        let entries = match collected {
            Ok(entries) => entries,
            // 한도를 넘었거나 받을 수 없는 글자가 있다. 어떤 오류인지는 종전 경로가 정한다.
            Err(_) => self.collect_requests(None)?,
        };
        let requests = entries.values().map(|(r, _)| r.clone()).collect();
        let source = self.canvas_metric_source_revision();
        let session = self.canvas_metrics.as_mut().unwrap();
        session.next_request = session
            .next_request
            .checked_add(1)
            .ok_or(MetricError::LimitExceeded)?;
        let revision = session.next_request;
        self.canvas_metrics.as_mut().unwrap().pending = Some(PendingCanvasRequests {
            context,
            revision,
            source,
            entries,
        });
        Ok(CanvasMetricBatch { revision, requests })
    }

    pub fn register_canvas_metric_replies(
        &mut self,
        context: MetricContext,
        revision: u64,
        replies: Vec<CanvasMetricReply>,
    ) -> Result<bool, MetricError> {
        if self.batch_mode {
            return Err(MetricError::EditInProgress);
        }
        let pending = self
            .canvas_metrics
            .as_ref()
            .and_then(|s| s.pending.as_ref())
            .ok_or(MetricError::ContextMismatch)?;
        if pending.context != context
            || pending.revision != revision
            || pending.source != self.canvas_metric_source_revision()
        {
            return Err(MetricError::ContextMismatch);
        }
        if replies.len() != pending.entries.len() {
            return Err(MetricError::ContextMismatch);
        }
        let mut seen = std::collections::BTreeSet::new();
        let mut entries = Vec::with_capacity(replies.len());
        for reply in replies {
            if !seen.insert(reply.key.clone()) {
                return Err(MetricError::DuplicateKey);
            }
            let (request, style) = pending
                .entries
                .get(&reply.key)
                .ok_or(MetricError::ContextMismatch)?;
            if reply.font != request.font || reply.cluster != request.cluster {
                return Err(MetricError::InvalidDescriptor);
            }
            entries.push(SupplementalMetric::from_canvas_measurement(
                style,
                &reply.cluster,
                &reply.font,
                reply.resolved_font,
                reply.measured_advance_px,
            )?);
        }
        let changed = self.register_canvas_metrics(context, entries)?;
        self.canvas_metrics.as_mut().unwrap().pending = None;
        Ok(changed)
    }

    /// 문서 전체를 훑는다. `memo` 가 없으면 종전의 수집 그대로다.
    fn collect_requests(
        &self,
        memo: Option<&mut RunMemo>,
    ) -> Result<BTreeMap<String, (CanvasMetricRequest, TextStyle)>, MetricError> {
        let mut collector = Collector {
            core: self,
            entries: BTreeMap::new(),
            work: 0,
            bytes: 0,
            memo,
        };
        for section in &self.document.sections {
            collector.paragraphs(&section.paragraphs, 0)?;
            for master in &section.section_def.master_pages {
                collector.paragraphs(&master.paragraphs, 0)?;
            }
        }
        Ok(collector.entries)
    }

    fn canvas_metric_source_revision(&self) -> (u64, Vec<u64>, u64) {
        (
            self.render_normalization.document_epoch,
            self.render_normalization.section_revisions.clone(),
            self.dpi.to_bits(),
        )
    }
}

#[cfg(test)]
mod run_memo_tests {
    use super::*;
    use crate::renderer::supplemental_metrics::MetricBackend;

    const CTX: MetricContext = MetricContext {
        document_generation: 1,
        font_generation: 1,
        backend: MetricBackend::Canvas2d,
    };

    fn sample() -> DocumentCore {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/rhwp-studio/public/samples/kps-ai.hwp"
        );
        DocumentCore::from_bytes(&std::fs::read(path).unwrap()).unwrap()
    }

    fn keys(batch: &CanvasMetricBatch) -> Vec<(String, String, String)> {
        batch
            .requests
            .iter()
            .map(|r| (r.key.clone(), r.cluster.clone(), r.font.clone()))
            .collect()
    }

    fn plain(core: &DocumentCore) -> Vec<(String, String, String)> {
        core.collect_requests(None)
            .unwrap()
            .into_values()
            .map(|(r, _)| (r.key, r.cluster, r.font))
            .collect()
    }

    fn last(core: &DocumentCore) -> (usize, usize) {
        core.canvas_metrics.as_ref().unwrap().run_memo.last
    }

    /// 보관소를 쓴 수집은 종전 수집과 같은 요청을 내고, 편집 뒤에는 바뀐 글 조각만 다시 판정한다.
    #[test]
    fn memoized_collection_matches_a_full_scan_and_rejudges_only_edited_runs() {
        let mut core = sample();
        let first = core.collect_canvas_metric_requests(CTX).unwrap();
        assert!(!first.requests.is_empty(), "견본에는 Canvas 로 재야 하는 글자가 있다");
        assert_eq!(keys(&first), plain(&core));
        let cold = last(&core);
        assert!(cold.1 > 100, "견본의 글 조각은 수백 개다: {cold:?}");

        let again = core.collect_canvas_metric_requests(CTX).unwrap();
        assert_eq!(keys(&again), keys(&first));
        assert_eq!(last(&core), (cold.0 + cold.1, 0), "바뀐 것이 없으면 아무것도 다시 판정하지 않는다");

        // 글만 있는 문단 한가운데에, 견본에 없을 글자를 넣는다.
        let para = core.document.sections[0]
            .paragraphs
            .iter()
            .position(|p| p.controls.is_empty() && p.text.chars().count() > 10)
            .unwrap();
        core.insert_text_native(0, para, 3, "가\u{2603}\u{2460}").unwrap();
        let after = core.collect_canvas_metric_requests(CTX).unwrap();
        assert_eq!(keys(&after), plain(&core));
        let (_, misses) = last(&core);
        assert!(
            (1..=8).contains(&misses),
            "글자 몇 개를 넣었는데 글 조각 {misses}개를 다시 판정했다"
        );

        core.delete_text_native(0, para, 3, 3).unwrap();
        let back = core.collect_canvas_metric_requests(CTX).unwrap();
        assert_eq!(keys(&back), plain(&core));
        assert_eq!(keys(&back), keys(&first));
    }

    /// 스타일이 달라진 글 조각은 글이 같아도 다시 판정한다. 글꼴 세대가 바뀌면 보관소를 새로 시작한다.
    #[test]
    fn a_style_or_font_generation_change_is_not_served_from_the_memo() {
        let mut core = sample();
        core.collect_canvas_metric_requests(CTX).unwrap();
        let cold = last(&core);
        core.collect_canvas_metric_requests(CTX).unwrap();
        assert_eq!(last(&core).1, 0);

        // 해소된 글자 모양을 직접 바꾼다 — 모든 글 조각의 TextStyle 이 달라진다.
        for style in core.styles.char_styles.iter_mut() {
            style.font_size += 1.0;
        }
        let batch = core.collect_canvas_metric_requests(CTX).unwrap();
        assert_eq!(last(&core), cold, "스타일이 달라지면 보관한 판정을 쓰지 않는다");
        assert_eq!(keys(&batch), plain(&core));

        let next = MetricContext {
            font_generation: 2,
            ..CTX
        };
        core.collect_canvas_metric_requests(next).unwrap();
        assert_eq!(last(&core), cold);
    }

    /// 한도는 보관소를 쓰든 안 쓰든 같은 자리에서 걸린다.
    #[test]
    fn admission_limits_are_unchanged() {
        let core = DocumentCore::new_empty();
        let request = |i: usize| CanvasMetricRequest {
            key: format!("k{i}"),
            cluster: "x".into(),
            font: "f".into(),
        };
        let style = TextStyle::default();
        let mut collector = Collector {
            core: &core,
            entries: BTreeMap::new(),
            work: 0,
            bytes: 0,
            memo: None,
        };
        for i in 0..MAX_SUPPLEMENTAL_ENTRIES {
            collector.admit(request(i), &style).unwrap();
        }
        assert!(collector.admit(request(0), &style).is_ok(), "이미 있는 열쇠는 세지 않는다");
        assert_eq!(
            collector.admit(request(MAX_SUPPLEMENTAL_ENTRIES), &style),
            Err(MetricError::LimitExceeded)
        );
    }

    /// 수동 측정: `cargo test run_memo_timing -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn run_memo_timing() {
        let mut core = sample();
        for label in ["처음(전부 새로)", "그대로", "그대로"] {
            let started = std::time::Instant::now();
            core.collect_canvas_metric_requests(CTX).unwrap();
            eprintln!("{label}: {:?} {:?}", started.elapsed(), last(&core));
        }
        core.insert_text_native(0, 5, 0, "가").unwrap();
        let started = std::time::Instant::now();
        core.collect_canvas_metric_requests(CTX).unwrap();
        eprintln!("글자 하나 넣은 뒤: {:?} {:?}", started.elapsed(), last(&core));
        let started = std::time::Instant::now();
        let scanned = core.collect_requests(None).unwrap().len();
        eprintln!("보관소 없이: {:?} 요청 {scanned}", started.elapsed());
    }
}
