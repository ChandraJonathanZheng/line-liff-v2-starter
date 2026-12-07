// Shrinks a menu photo to at most 1600px and re-encodes it as WebP, returning a data URL under 1.5 MB.
export async function compressMenuImage(file) {
  if (!file?.type.startsWith("image/")) throw new Error("Choose an image file.");
  const sourceUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => { const element = new Image(); element.onload = () => resolve(element); element.onerror = () => reject(new Error("Couldn't open this image. Try another one.")); element.src = sourceUrl; });
    const scale = Math.min(1, 1600 / image.width, 1600 / image.height);
    const canvas = document.createElement("canvas"); canvas.width = Math.round(image.width * scale); canvas.height = Math.round(image.height * scale);
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => canvas.toBlob((blob) => {
      if (!blob) return reject(new Error("Couldn't compress this image. Try another one."));
      if (blob.size > 1_500_000) return reject(new Error("This image is still larger than 1.5 MB. Choose a smaller image."));
      const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error("Couldn't compress this image. Try another one.")); reader.readAsDataURL(blob);
    }, "image/webp", 0.78));
  } finally { URL.revokeObjectURL(sourceUrl); }
}
