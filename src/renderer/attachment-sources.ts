export async function attachmentSources(files: File[]) {
  const sources = [];
  for (const file of files) {
    const path = window.yispace.filePath(file);
    if (path) sources.push({ path });
    else {
      if (file.size > 25 * 1024 * 1024) throw new Error(`${file.name} 超过大小限制`);
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('文件读取失败'));
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.readAsDataURL(file);
      });
      sources.push({ name: file.name, data });
    }
  }
  return sources;
}
