import { isBotAvatarImage } from "@t3tools/client-runtime/bots";
import { removeTemporaryCapture } from "./composerImages";
import { beginForegroundHandoff } from "./foreground-handoff";

/** Keep the original on the device. Only a newly encoded square goes into the Bot draft. */
export async function pickBotAvatarPhoto(): Promise<string | null> {
  const endHandoff = beginForegroundHandoff();
  try {
    const { launchImageLibraryAsync } = await import("expo-image-picker");
    const result = await launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 1,
      shouldDownloadFromNetwork: true,
    });
    if (result.canceled) return null;
    const [asset] = result.assets;
    if (!asset) throw new Error("Missing avatar photo");
    const { Paths, Directory, File } = await import("expo-file-system");
    try {
      const { ImageManipulator, SaveFormat } = await import("expo-image-manipulator");
      const source = ImageManipulator.manipulate(asset.uri, { maxWidth: 512, maxHeight: 512 });
      const image = await source.renderAsync().finally(() => source.release());
      try {
        const side = Math.min(image.width, image.height);
        const size = Math.min(side, 96);
        const crop = ImageManipulator.manipulate(image)
          .crop({
            originX: Math.floor((image.width - side) / 2),
            originY: Math.floor((image.height - side) / 2),
            width: side,
            height: side,
          })
          .resize({ width: size, height: size });
        const square = await crop.renderAsync().finally(() => crop.release());
        try {
          for (const compress of [0.84, 0.65, 0.45]) {
            const saved = await square.saveAsync({
              format: SaveFormat.JPEG,
              compress,
              base64: true,
            });
            await removeTemporaryCapture(saved.uri);
            const url = "data:image/jpeg;base64," + saved.base64;
            if (isBotAvatarImage(url)) return url;
          }
          throw new Error("Avatar photo exceeds the size limit");
        } finally {
          square.release();
        }
      } finally {
        image.release();
      }
    } finally {
      // Only remove the picker's cache copy, never a source supplied by a content provider.
      if (
        asset.uri.startsWith("file:") &&
        new File(asset.uri).parentDirectory.uri === new Directory(Paths.cache, "ImagePicker").uri
      ) {
        await removeTemporaryCapture(asset.uri);
      }
    }
  } finally {
    endHandoff();
  }
}
