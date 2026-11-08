export function blobBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file"));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("Could not read the file"));
        return;
      }
      const separator = result.indexOf(",");
      resolve(separator < 0 ? "" : result.slice(separator + 1));
    };
    reader.readAsDataURL(blob);
  });
}
