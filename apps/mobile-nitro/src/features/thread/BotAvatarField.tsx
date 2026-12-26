import {
  BOT_AVATAR_EMOJIS,
  BOT_LIMITS,
  DEFAULT_BOT_AVATAR,
  type BotDraft,
} from "@t3tools/client-runtime/bots";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { BotAvatar } from "../../ui/BotAvatar.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { dismissKeyboard } from "../../ui/uikit.ts";
import { FieldRow } from "../settings/controls.tsx";

const tile = { width: 44, height: 44, alignItems: "center", justifyContent: "center" } as const;
const action = {
  minHeight: 44,
  flexDirection: "row",
  alignItems: "center",
  gap: 6,
  paddingHorizontal: 6,
} as const;

export function BotAvatarField(props: {
  readonly bot: BotDraft;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
  readonly onChoosePhoto: (() => Promise<boolean>) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const { bot, disabled, onChoosePhoto } = props;
  const avatar = bot.avatar.trim() || DEFAULT_BOT_AVATAR;
  const change = (value: string) => {
    setFailed(false);
    props.onChange(value);
  };
  const select = (value: string) => {
    dismissKeyboard();
    change(value);
    setExpanded(false);
  };
  return (
    <View layout={{ paddingVertical: 6 }}>
      <View
        layout={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          paddingHorizontal: 8,
        }}
      >
        <Pressable
          layout={action}
          disabled={disabled}
          onPress={() => {
            dismissKeyboard();
            setExpanded(!expanded);
          }}
        >
          <BotAvatar bot={bot} size={32} />
          <Text fontSize={14} color={theme.foreground}>
            {m(msg("Emoji"))}
          </Text>
          <Icon name={expanded ? "chevron.up" : "chevron.down"} size={12} color={theme.muted} />
        </Pressable>
        <View layout={{ flex: 1 }} />
        {onChoosePhoto ? (
          <Pressable
            layout={action}
            disabled={disabled}
            onPress={async () => {
              dismissKeyboard();
              setExpanded(false);
              setFailed(false);
              setFailed(!(await onChoosePhoto()));
            }}
          >
            <Icon name="photo" size={16} color={theme.primaryText} />
            <Text fontSize={14} fontWeight="medium" color={theme.primaryText}>
              {m(msg("Upload photo"))}
            </Text>
          </Pressable>
        ) : null}
        {bot.avatarImage || avatar !== DEFAULT_BOT_AVATAR ? (
          <Pressable
            accessibilityTitle={m(msg("Reset to default"))}
            disabled={disabled}
            layout={tile}
            onPress={() => select(DEFAULT_BOT_AVATAR)}
          >
            <Icon name="xmark.circle" size={18} color={theme.muted} />
          </Pressable>
        ) : null}
      </View>
      {failed ? (
        <Text
          fontSize={14}
          color={theme.danger}
          numberOfLines={0}
          layout={{ paddingHorizontal: 16 }}
        >
          {m(msg("Couldn't use this photo. Choose another image."))}
        </Text>
      ) : null}
      {expanded ? (
        <>
          <FieldRow
            placeholder={m(msg("Emoji"))}
            defaultValue={bot.avatarImage ? "" : bot.avatar}
            disabled={disabled}
            onChange={change}
            verbatim
            takesEdit={(_, value) => value.length > BOT_LIMITS.avatar}
          />
          <View layout={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center" }}>
            {BOT_AVATAR_EMOJIS.map((title) => {
              const selected = !bot.avatarImage && avatar === title;
              return (
                <Pressable
                  key={title}
                  accessibilityTitle={selected ? m(msg`${{ title }} (selected)`) : title}
                  layout={{ ...tile, borderWidth: selected ? 1 : 0 }}
                  style={
                    selected
                      ? { cornerRadius: 12, borderColor: theme.primary, background: theme.subtle }
                      : {}
                  }
                  disabled={disabled}
                  onPress={() => select(title)}
                >
                  <Text fontSize={24}>{title}</Text>
                </Pressable>
              );
            })}
          </View>
        </>
      ) : null}
    </View>
  );
}
