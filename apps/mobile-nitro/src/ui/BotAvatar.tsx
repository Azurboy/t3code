import { DEFAULT_BOT_AVATAR, isBotAvatarImage, type BotDraft } from "@t3tools/client-runtime/bots";
import { Text, View } from "nitro-ui-renderer";
import { RemoteImage } from "./RemoteImage.tsx";

export function BotAvatar({
  bot,
  size,
}: {
  readonly bot: Pick<BotDraft, "avatar" | "avatarImage">;
  readonly size: number;
}) {
  const fallback = (
    <Text
      fontSize={size * 0.82}
      numberOfLines={1}
      textAlign="center"
      layout={{ maxWidth: size * 2 }}
    >
      {bot.avatar.trim() || DEFAULT_BOT_AVATAR}
    </Text>
  );
  if (!isBotAvatarImage(bot.avatarImage)) return fallback;
  // Nitro has no image error event. An opaque JPEG covers the fallback only once it decodes.
  return (
    <View
      layout={{
        width: size,
        height: size,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
      }}
      style={{ cornerRadius: size / 2 }}
    >
      {fallback}
      <View layout={{ position: "absolute", top: 0, left: 0 }}>
        <RemoteImage url={bot.avatarImage} size={size} />
      </View>
    </View>
  );
}
