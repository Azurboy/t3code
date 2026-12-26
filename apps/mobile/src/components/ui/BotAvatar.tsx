import { DEFAULT_BOT_AVATAR, isBotAvatarImage, type BotDraft } from "@t3tools/client-runtime/bots";
import { useState } from "react";
import { Image } from "react-native";
import { AppText } from "./AppText";

export function BotAvatar({
  bot,
  size,
}: {
  readonly bot: Pick<BotDraft, "avatar" | "avatarImage">;
  readonly size: number;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const photo = bot.avatarImage;
  if (photo !== failed && isBotAvatarImage(photo)) {
    return (
      <Image
        source={{ uri: photo }}
        resizeMode="cover"
        style={{ width: size, height: size, borderRadius: size / 2 }}
        onError={() => setFailed(photo)}
      />
    );
  }
  return (
    <AppText
      numberOfLines={1}
      style={{ fontSize: size * 0.82, textAlign: "center", maxWidth: size * 2 }}
    >
      {bot.avatar.trim() || DEFAULT_BOT_AVATAR}
    </AppText>
  );
}
