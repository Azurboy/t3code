import { DEFAULT_BOT_AVATAR, isBotAvatarImage } from "@t3tools/client-runtime/bots";
import type { BotProfile } from "@t3tools/contracts/bots";
import { useState } from "react";

import { cn } from "~/lib/utils";

export function BotAvatar({
  bot,
  className,
}: {
  bot: Pick<BotProfile, "avatar" | "avatarImage">;
  className?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = bot.avatarImage;
  return (
    <span aria-hidden className={cn("shrink-0", className)}>
      {isBotAvatarImage(src) && failedSrc !== src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          className="inline-block size-[1em] rounded-full object-cover align-middle"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        bot.avatar || DEFAULT_BOT_AVATAR
      )}
    </span>
  );
}
