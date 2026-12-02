//! 편집 오류 경계용 문서 모델 지문과 파생 상태 재구성.
//!
//! 편집기(studio)는 편집 명령이 예외를 던졌을 때 "문서가 명령 전 그대로인가"를 증명하지 못하면 그 문서의
//! 편집을 통째로 막는다(`rhwp-studio/src/core/command-error.ts`). 엔진이 인자 검사에서 거절한 명령처럼
//! 문서를 건드리기 전에 난 실패도 구분할 길이 없어 함께 막혔다.
//!
//! 여기서는 그 증명에 쓸 두 가지를 낸다.
//!
//! - [`DocumentCore::document_model_digest_native`] — 문서 모델(저장 산출물에 실리는 상태) 전체의 지문.
//!   편집기가 한가할 때 떠 두었다가, 실패 직후의 지문과 같으면 그 명령은 문서를 바꾸지 않은 것이다.
//!   구역·DocInfo 지문은 저장 경로의 raw 캐시 봉인(`model::raw_provenance`)이 쓰는 것과 같은 함수다 —
//!   새 필드가 생기면 그쪽 전수 구조분해가 컴파일 오류로 갱신을 강제한다.
//! - [`DocumentCore::rebuild_derived_state_checked_native`] — 모델은 그대로지만 실패한 명령이 조판 캐시를
//!   건드렸을 수 있으므로, 파생 상태를 모델에서 전부 다시 만든다.
//!
//! 지문은 같은 프로세스·같은 문서 인스턴스 안에서만 견준다(저장하지 않는다). 그림 같은 바이너리는
//! 내용을 훑지 않고 "같은 버퍼인가"(주소·길이)로 본다 — 버퍼를 갈아끼우면 달라지고, 그대로면 같다.

use crate::document_core::DocumentCore;
use crate::error::HwpError;
use crate::model::bin_data::BinDataBytes;
use crate::model::raw_provenance::{doc_info_model_digest, section_model_digest};

fn update_len(hasher: &mut blake3::Hasher, len: usize) {
    hasher.update(&(len as u64).to_le_bytes());
}

fn update_str(hasher: &mut blake3::Hasher, text: &str) {
    update_len(hasher, text.len());
    hasher.update(text.as_bytes());
}

/// 바이트 버퍼의 정체 — 길이와 주소. 내용을 읽지 않는다.
fn update_buffer_identity(hasher: &mut blake3::Hasher, bytes: &[u8]) {
    update_len(hasher, bytes.len());
    update_len(hasher, bytes.as_ptr() as usize);
}

impl DocumentCore {
    /// 문서 모델 전체의 지문(hex). 조판 캐시·raw 캐시는 넣지 않는다.
    pub fn document_model_digest_native(&self) -> String {
        let crate::model::document::Document {
            header,
            doc_properties,
            doc_info,
            sections,
            preview,
            bin_data_content,
            extra_streams,
            hwpx_aux_entries,
            is_hwp3_variant,
            is_hwpx_variant,
            provenance,
        } = &self.document;

        let mut hasher = blake3::Hasher::new();
        update_str(&mut hasher, &format!("{header:?}"));
        hasher.update(&doc_info_model_digest(doc_info, doc_properties));
        update_len(&mut hasher, sections.len());
        for section in sections {
            hasher.update(&section_model_digest(section));
        }
        // 미리보기는 저장할 때 다시 만든다 — 있는지와 크기만 본다
        match preview {
            None => update_len(&mut hasher, 0),
            Some(p) => {
                update_len(&mut hasher, 1);
                update_len(&mut hasher, p.image.as_ref().map_or(0, |i| i.data.len()));
                update_len(&mut hasher, p.text.as_ref().map_or(0, |t| t.len()));
            }
        }
        update_len(&mut hasher, bin_data_content.len());
        for item in bin_data_content {
            hasher.update(&item.id.to_le_bytes());
            update_str(&mut hasher, &item.extension);
            match &item.data {
                BinDataBytes::Loaded(bytes) => {
                    hasher.update(&[0]);
                    update_buffer_identity(&mut hasher, bytes);
                }
                BinDataBytes::Lazy { resolver, key } => {
                    hasher.update(&[1]);
                    update_len(
                        &mut hasher,
                        std::sync::Arc::as_ptr(resolver) as *const () as usize,
                    );
                    update_str(&mut hasher, key);
                }
            }
        }
        for entries in [extra_streams, hwpx_aux_entries] {
            update_len(&mut hasher, entries.len());
            for (path, bytes) in entries {
                update_str(&mut hasher, path);
                update_buffer_identity(&mut hasher, bytes);
            }
        }
        hasher.update(&[*is_hwp3_variant as u8, *is_hwpx_variant as u8]);
        update_str(&mut hasher, &format!("{provenance:?}"));
        hasher.finalize().to_hex().to_string()
    }

    /// 파생 상태(스타일 해석·문단 구성·쪽 나눔·쪽 트리)를 모델에서 전부 다시 만든다.
    ///
    /// 편집 묶음(batch)이 열려 있으면 거절한다 — 실패한 명령이 묶음을 닫지 못하고 나간 상태라
    /// 다시 만들어도 그 뒤 쪽 나눔이 계속 미뤄진다. 호출자는 그 문서를 믿지 않아야 한다.
    pub fn rebuild_derived_state_checked_native(&mut self) -> Result<(), HwpError> {
        if self.batch_mode {
            return Err(HwpError::RenderError(
                "편집 묶음이 열려 있어 파생 상태를 다시 만들 수 없습니다".to_string(),
            ));
        }
        self.rebuild_derived_state();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blank() -> DocumentCore {
        let mut core = DocumentCore::new_empty();
        core.create_blank_document_native().expect("blank document");
        core.insert_text_native(0, 0, 0, "첫 문단").expect("insert text");
        core
    }

    #[test]
    fn digest_is_stable_and_follows_the_model() {
        let mut core = blank();
        let before = core.document_model_digest_native();
        assert_eq!(before, core.document_model_digest_native(), "같은 모델은 같은 지문");
        assert_eq!(before.len(), 64);

        // 파생 상태만 다시 만든 것은 문서를 바꾸지 않는다
        let pages = core.page_count();
        core.rebuild_derived_state_checked_native().unwrap();
        assert_eq!(before, core.document_model_digest_native());
        assert_eq!(pages, core.page_count());

        // 엔진이 거절한 명령(없는 문단)은 문서를 바꾸지 않는다
        assert!(core.insert_text_native(0, 999, 0, "x").is_err());
        assert_eq!(before, core.document_model_digest_native());

        core.insert_text_native(0, 0, 0, "가").expect("insert text");
        let edited = core.document_model_digest_native();
        assert_ne!(before, edited, "글이 바뀌면 지문이 바뀐다");

        core.document.doc_info.char_shapes.push(Default::default());
        assert_ne!(edited, core.document_model_digest_native(), "글자 모양 목록이 바뀌면 지문이 바뀐다");
    }

    #[test]
    fn digest_ignores_raw_stream_cache() {
        let mut core = blank();
        let before = core.document_model_digest_native();
        core.document.sections[0].raw_stream = Some(vec![1, 2, 3]);
        assert_eq!(before, core.document_model_digest_native());
    }

    #[test]
    fn binary_entries_are_compared_by_buffer() {
        let mut core = blank();
        core.document
            .extra_streams
            .push(("Scripts/x".to_string(), vec![0u8; 16]));
        let before = core.document_model_digest_native();
        assert_eq!(before, core.document_model_digest_native());
        core.document.extra_streams[0].1 = vec![0u8; 17];
        assert_ne!(before, core.document_model_digest_native());
    }

    #[test]
    fn rebuild_is_refused_inside_an_open_batch() {
        let mut core = blank();
        core.batch_mode = true;
        assert!(core.rebuild_derived_state_checked_native().is_err());
        core.batch_mode = false;
        assert!(core.rebuild_derived_state_checked_native().is_ok());
    }
}
