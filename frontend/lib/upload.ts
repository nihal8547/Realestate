import { ApiError } from './api';

const MAX = 8 * 1024 * 1024;

/** Phone photos are large. They are made smaller here, so that sending works on a slow line. */
export async function prepareFile(file: File): Promise<Blob> {
  let out: Blob = file;
  if (file.type.startsWith('image/') && (file.size > 1_500_000 || !/jpeg|png|webp/.test(file.type))) {
    const smaller = await shrink(file).catch(() => null);
    if (smaller && (smaller.size < file.size || !/jpeg|png|webp/.test(file.type))) out = smaller;
  }
  if (out.size > MAX) throw new ApiError('The file is too large. The limit is 8 MB.', 413);
  return out;
}

async function shrink(file: File): Promise<Blob | null> {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, 2000 / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  return new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.85));
}
