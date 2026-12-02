// E2E 전용 Vite 설정 — 파일 감시와 HMR 을 끈다.
//
// 같은 체크아웃에서 누가 파일을 저장하면 개발 서버가 페이지를 새로 고치려 하고, 문서가 저장 안 된
// 상태라 beforeunload 확인 창이 떠서 헤드리스 페이지가 멈춘다. 감시를 끄면 그 일이 없다.
// 대신 소스를 고친 뒤에는 서버를 다시 띄워야 바뀐 코드가 실린다(harness.mjs 의 startStudio 가 매번 새로 띄운다).
import { defineConfig, mergeConfig } from 'vite';
import base from '../vite.config.ts';

export default mergeConfig(
  base,
  defineConfig({
    server: { hmr: false, watch: null, strictPort: true },
  }),
);
