import { parseDocument } from './document-parser';
process.parentPort.once('message', (event) => {
  void parseDocument(event.data.path)
    .then((result) => process.parentPort.postMessage(result))
    .catch((error) =>
      process.parentPort.postMessage({
        text: '',
        images: [],
        status: 'unavailable',
        notice: `正文读取失败：${String(error).slice(0, 180)}`,
      }),
    );
});
