import { photoDimensions, type PhotoKind } from '@junction/shared';

const supported = new Set(['image/jpeg', 'image/png', 'image/webp']);
export type CroppedPhoto = { pixels: ArrayBuffer; preview: string };

export async function cropPhoto(file: File, kind: PhotoKind): Promise<CroppedPhoto> {
  if (!supported.has(file.type) || file.size > 8 * 1024 * 1024) throw Error('Choose a JPG, PNG or WebP image up to 8 MiB.');
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const signature = String.fromCharCode(...header);
  if (!(file.type === 'image/jpeg' && header[0] === 255 && header[1] === 216 && header[2] === 255 ||
    file.type === 'image/png' && signature.startsWith('\x89PNG\r\n\x1a\n') ||
    file.type === 'image/webp' && signature.startsWith('RIFF') && signature.slice(8) === 'WEBP')) {
    throw Error('This file does not match the selected image type.');
  }
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw Error('This image could not be opened. Choose a different file.'); }
  try {
    if (bitmap.width > 6000 || bitmap.height > 6000 || bitmap.width * bitmap.height > 24_000_000) {
      throw Error('Choose an image no larger than 24 megapixels.');
    }
    const [width, height] = photoDimensions[kind];
    const ratio = width / height;
    const cropWidth = Math.min(bitmap.width, bitmap.height * ratio);
    const cropHeight = cropWidth / ratio;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!context) throw Error('This browser could not resize the photo.');
    context.fillStyle = '#242821';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, (bitmap.width - cropWidth) / 2, (bitmap.height - cropHeight) / 2, cropWidth, cropHeight, 0, 0, width, height);
    const rgba = context.getImageData(0, 0, width, height).data;
    const pixels = new ArrayBuffer(width * height * 3);
    const rgb = new Uint8Array(pixels);
    for (let source = 0, target = 0; source < rgba.length; source += 4) {
      rgb[target++] = rgba[source];
      rgb[target++] = rgba[source + 1];
      rgb[target++] = rgba[source + 2];
    }
    return { pixels, preview: canvas.toDataURL() };
  } finally { bitmap.close(); }
}
