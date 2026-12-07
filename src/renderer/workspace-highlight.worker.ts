import { highlightCode } from './code-highlight';

self.onmessage = ({ data }: MessageEvent<{ text: string; language: string }>) => {
  self.postMessage(highlightCode(data.text, data.language, Infinity));
};
