import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { WeixinError, type WeixinRequest } from './weixin-api';

export async function uploadWeixinImage(
  path: string,
  account: { baseUrl: string; userId: string; token: string },
  request: WeixinRequest,
  signal: AbortSignal,
) {
  const maxSize = 10 * 1024 * 1024;
  const file = await stat(path).catch(() => undefined);
  if (!file?.isFile() || file.size > maxSize) throw new WeixinError('图片不存在或超过 10 MB，请重新交付。');
  const image = await readFile(path).catch(() => { throw new WeixinError('无法读取图片附件。'); });
  const signature = image.subarray(0, 12).toString('hex');
  if (image.length > maxSize || !/^(89504e470d0a1a0a|ffd8ff|52494646[\da-f]{8}57454250)/.test(signature))
    throw new WeixinError('请选择有效的 PNG、JPEG 或 WebP 图片。');
  const key = randomBytes(16);
  const fileKey = randomBytes(16).toString('hex');
  const cipher = createCipheriv('aes-128-ecb', key, null);
  const encrypted = Buffer.concat([cipher.update(image), cipher.final()]);
  const upload = await request(account.baseUrl, '/ilink/bot/getuploadurl', {
    token: account.token,
    signal,
    body: {
      filekey: fileKey, media_type: 1, to_user_id: account.userId, rawsize: image.length,
      rawfilemd5: createHash('md5').update(image).digest('hex'), filesize: encrypted.length,
      no_need_thumb: true, aeskey: key.toString('hex'),
    },
  });
  if (!upload.upload_full_url && !upload.upload_param) throw new WeixinError('微信未返回图片上传地址。');
  let url: URL;
  try {
    url = new URL(upload.upload_full_url || 'https://novac2c.cdn.weixin.qq.com/c2c/upload');
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.weixin.qq.com') || url.username || url.password || url.port)
      throw new Error();
  } catch { throw new WeixinError('微信返回的图片上传地址无效。'); }
  if (!upload.upload_full_url) {
    url.searchParams.set('encrypted_query_param', upload.upload_param);
    url.searchParams.set('filekey', fileKey);
  }
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/octet-stream' },
    body: encrypted, signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
  }).catch(() => { throw new WeixinError('微信图片上传中断，可重试。'); });
  const param = response.headers.get('x-encrypted-param');
  await response.body?.cancel();
  if (!response.ok || !param) throw new WeixinError('微信图片上传失败，可重试。');
  return {
    type: 2,
    image_item: {
      media: { encrypt_query_param: param, aes_key: Buffer.from(key.toString('hex')).toString('base64'), encrypt_type: 1 },
      mid_size: encrypted.length,
    },
  };
}
