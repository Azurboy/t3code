import {
  BOT_AVATAR_EMOJIS,
  BOT_LIMITS,
  DEFAULT_BOT_AVATAR,
  type BotDraft,
} from "@t3tools/client-runtime/bots";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Keyboard, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { BotAvatar } from "../../components/ui/BotAvatar";
import { cn } from "../../lib/cn";

export function BotAvatarField(props: {
  readonly bot: BotDraft;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
  readonly onChoosePhoto: (() => Promise<boolean>) | undefined;
}) {
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const { bot, disabled, onChoosePhoto } = props;
  const avatar = bot.avatar.trim() || DEFAULT_BOT_AVATAR;
  const change = (value: string) => {
    setFailed(false);
    props.onChange(value);
  };
  const select = (value: string) => {
    Keyboard.dismiss();
    change(value);
    setExpanded(false);
  };
  return (
    <View className="gap-1.5">
      <View className="flex-row flex-wrap items-center rounded-2xl border border-input-border bg-input px-2 py-1">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded, disabled }}
          className="min-h-[44px] flex-row items-center gap-2 px-1.5 active:opacity-60"
          disabled={disabled}
          onPress={() => {
            Keyboard.dismiss();
            setExpanded(!expanded);
          }}
        >
          <BotAvatar bot={bot} size={32} />
          <Text className="text-sm">{m(msg("Emoji"))}</Text>
          <SymbolView
            name={expanded ? "chevron.up" : "chevron.down"}
            size={12}
            tintColorClassName="accent-icon-muted"
          />
        </Pressable>
        {onChoosePhoto ? (
          <Pressable
            accessibilityRole="button"
            className="ml-auto min-h-[44px] flex-row items-center gap-1.5 px-2 active:opacity-60"
            disabled={disabled}
            onPress={async () => {
              Keyboard.dismiss();
              setExpanded(false);
              setFailed(false);
              setFailed(!(await onChoosePhoto()));
            }}
          >
            <SymbolView name="photo" size={16} tintColorClassName="accent-primary-text" />
            <Text className="text-sm font-t3-medium text-primary-text">
              {m(msg("Upload photo"))}
            </Text>
          </Pressable>
        ) : null}
        {bot.avatarImage || avatar !== DEFAULT_BOT_AVATAR ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={m(msg("Reset to default"))}
            disabled={disabled}
            className="size-[44px] items-center justify-center active:opacity-60"
            onPress={() => select(DEFAULT_BOT_AVATAR)}
          >
            <SymbolView name="xmark.circle" size={18} tintColorClassName="accent-icon-muted" />
          </Pressable>
        ) : null}
      </View>
      {failed ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {m(msg("Couldn't use this photo. Choose another image."))}
        </Text>
      ) : null}
      {expanded ? (
        <>
          <TextInput
            accessibilityLabel={m(msg("Emoji"))}
            placeholder={m(msg("Emoji"))}
            editable={!disabled}
            value={bot.avatarImage ? "" : bot.avatar}
            onChangeText={change}
            selectTextOnFocus
            maxLength={BOT_LIMITS.avatar}
            autoCorrect={false}
            autoCapitalize="none"
          />
          <View className="flex-row flex-wrap justify-center">
            {BOT_AVATAR_EMOJIS.map((emoji) => {
              const selected = !bot.avatarImage && avatar === emoji;
              return (
                <Pressable
                  key={emoji}
                  accessibilityRole="button"
                  accessibilityLabel={emoji}
                  accessibilityState={{ selected, disabled }}
                  className={cn(
                    "size-[44px] items-center justify-center rounded-xl active:opacity-60",
                    selected && "border border-primary bg-subtle",
                  )}
                  disabled={disabled}
                  onPress={() => select(emoji)}
                >
                  <Text className="text-2xl">{emoji}</Text>
                </Pressable>
              );
            })}
          </View>
        </>
      ) : null}
    </View>
  );
}
