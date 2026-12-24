import { IMAGE_EXTENSIONS } from "../domain/pictures";

/** Enough to read a page of print. A phone's own photos are several MB each, which sync has to carry, and may refuse. */
const LONGEST_SIDE = 2400;
const QUALITY = 0.82;

/** Named one by one: for these an iPhone hands over its photos as JPEG, for `image/*` perhaps as HEIC, which nothing here can show. */
const ACCEPT = "image/jpeg,image/png,image/webp";

/** Lets the user choose several photos; none when they change their mind. Call it straight from a click. */
export function choosePhotos(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = ACCEPT;
    // iOS may drop an input that isn't in the page while its picker is open.
    input.hidden = true;
    document.body.appendChild(input);
    const finish = () => {
      resolve([...input.files ?? []]);
      input.remove();
    };
    input.addEventListener("change", finish, { once: true });
    input.addEventListener("cancel", finish, { once: true });
    input.click();
  });
}

/** A photo as it is kept: as JPEG and no larger than needed, upright, and without where it was taken. */
export async function readPhoto(file: File): Promise<{ extension: string; data: Uint8Array }> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, LONGEST_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This device can't read the photo.");
    // JPEG has no transparency; what is see-through would turn black.
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", QUALITY));
    // An iPhone gives canvases little memory, and frees it late.
    canvas.width = canvas.height = 0;
    if (!blob) throw new Error("This device can't read the photo.");
    return { extension: "jpg", data: new Uint8Array(await blob.arrayBuffer()) };
  } catch (error) {
    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    // Better large than lost, as long as it can be shown.
    if (IMAGE_EXTENSIONS.has(extension)) return { extension, data: new Uint8Array(await file.arrayBuffer()) };
    throw error;
  } finally {
    URL.revokeObjectURL(url);
  }
}
