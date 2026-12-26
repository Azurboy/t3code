import {
  BOT_AVATAR_EMOJIS,
  BOT_LIMITS,
  DEFAULT_BOT_AVATAR,
  isBotAvatarImage,
  type BotDraft,
} from "@t3tools/client-runtime/bots";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ImagePlusIcon, RotateCcwIcon } from "lucide-react";
import { useRef, useState } from "react";

import { firstEmoji } from "~/projectIconOptions";
import { BotAvatar } from "./BotAvatar";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";

const ACCEPTED_IMAGES = ["image/jpeg", "image/png", "image/webp"];

// Re-encode a small square locally so the original photo and its metadata never leave the device.
async function thumbnail(file: File) {
  if (!ACCEPTED_IMAGES.includes(file.type) || file.size > 20 * 1024 * 1024) return null;
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const side = Math.min(bitmap.width, bitmap.height);
    for (const size of [96, 64]) {
      canvas.width = canvas.height = size;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, size, size);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(
        bitmap,
        (bitmap.width - side) / 2,
        (bitmap.height - side) / 2,
        side,
        side,
        0,
        0,
        size,
        size,
      );
      for (const quality of [0.86, 0.68, 0.5]) {
        const url = canvas.toDataURL("image/jpeg", quality);
        if (isBotAvatarImage(url)) return url;
      }
    }
    return null;
  } finally {
    bitmap.close();
  }
}

type Avatar = Pick<BotDraft, "avatar" | "avatarImage">;

export function BotAvatarPicker({
  id,
  value,
  canUpload,
  disabled,
  onChange,
  onBusyChange,
}: {
  id: string;
  value: Avatar;
  canUpload: boolean;
  disabled: boolean;
  onChange: (value: Avatar) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const gt = useGT();
  const file = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const select = (avatar: string) => {
    onChange({ avatar, avatarImage: null });
    setOpen(false);
  };
  const upload = async (photo: File) => {
    onBusyChange(true);
    setFailed(false);
    try {
      const image = await thumbnail(photo);
      if (!image) {
        setFailed(true);
        return;
      }
      onChange({ avatar: value.avatar || DEFAULT_BOT_AVATAR, avatarImage: image });
      setOpen(false);
    } catch {
      setFailed(true);
    } finally {
      onBusyChange(false);
    }
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setFailed(false);
        setOpen(next);
      }}
    >
      <PopoverTrigger
        id={id}
        aria-label={gt`Avatar`}
        disabled={disabled}
        render={<Button variant="outline" className="w-full" />}
      >
        <BotAvatar
          bot={{ ...value, avatar: value.avatar || DEFAULT_BOT_AVATAR }}
          className="max-w-8 truncate text-xl"
        />
        <ChevronDownIcon aria-hidden className="size-3 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverPopup align="start" width="md" padding="compact" aria-label={gt`Avatar`}>
        <div className="grid grid-cols-8 gap-y-0.5">
          {BOT_AVATAR_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              aria-pressed={!value.avatarImage && value.avatar === emoji}
              disabled={disabled}
              className="flex aspect-square cursor-pointer items-center justify-center rounded-md text-xl hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none aria-pressed:bg-accent aria-pressed:ring-1 aria-pressed:ring-border aria-pressed:ring-inset"
              onClick={() => select(emoji)}
            >
              {emoji}
            </button>
          ))}
        </div>
        <div className="mt-2 flex items-center gap-1.5 border-t pt-2">
          <div className="min-w-0 flex-1">
            <Input
              aria-label={gt`Custom emoji`}
              placeholder={gt`Emoji`}
              disabled={disabled}
              value={
                value.avatarImage || BOT_AVATAR_EMOJIS.some((e) => e === value.avatar)
                  ? ""
                  : value.avatar
              }
              maxLength={BOT_LIMITS.avatar}
              onChange={(event) => {
                const text = event.target.value;
                onChange({ avatar: firstEmoji(text) ?? text, avatarImage: null });
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.stopPropagation();
                  setOpen(false);
                }
              }}
            />
          </div>
          {canUpload ? (
            <>
              <input
                hidden
                type="file"
                ref={file}
                accept={ACCEPTED_IMAGES.join(",")}
                onChange={(event) => {
                  const photo = event.target.files?.[0];
                  event.target.value = "";
                  if (photo) void upload(photo);
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() => file.current?.click()}
              >
                <ImagePlusIcon aria-hidden />
                <T>Upload photo</T>
              </Button>
            </>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Reset avatar`}
            title={gt`Reset avatar`}
            disabled={disabled}
            onClick={() => select(DEFAULT_BOT_AVATAR)}
          >
            <RotateCcwIcon aria-hidden />
          </Button>
        </div>
        {failed ? (
          <p className="mt-2 text-xs text-destructive" role="alert">
            <T>Choose a JPG, PNG, or WebP image up to 20 MB.</T>
          </p>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
