import { useAtomValue } from "@effect/atom-react";
import { botActivityRequest, recentBotActivity } from "@t3tools/client-runtime/bot-chats";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useNowMinuteMs } from "../../lib/clock";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

export function BotRecentActivity({ home }: { home: ScopedThreadRef }) {
  const m = useMessages();
  const openThread = useOpenLinkedThread();
  const [expanded, setExpanded] = useState(false);
  const response = useAtomValue(orchestrationEnvironment.threadSearch(botActivityRequest(home)));
  const activity = recentBotActivity(response, home.threadId, useNowMinuteMs());
  if (activity.length === 0) return null;
  return (
    <View className="flex-row items-start gap-2 bg-thread-canvas px-4">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        disabled={activity.length === 1}
        onPress={() => setExpanded(!expanded)}
        className="h-11 flex-row items-center gap-1 active:opacity-70"
      >
        <Text className="text-xs text-foreground-muted">{m(msg("Activity"))}</Text>
        {activity.length > 1 ? (
          <SymbolView
            name={expanded ? "chevron.up" : "chevron.down"}
            size={12}
            tintColorClassName="accent-foreground-muted"
          />
        ) : null}
      </Pressable>
      <ScrollView className="max-h-36 flex-1" keyboardShouldPersistTaps="handled">
        {(expanded ? activity : activity.slice(0, 1)).map((row) => (
          <Pressable
            key={row.threadId}
            accessibilityRole="button"
            className="min-h-11 justify-center active:opacity-70"
            onPress={() =>
              openThread({ environmentId: home.environmentId, threadId: row.threadId })
            }
          >
            <Text numberOfLines={1} className="text-sm font-t3-medium">
              {row.title || row.question}
            </Text>
            {row.answer ? (
              <Text numberOfLines={1} className="text-xs text-foreground-muted">
                {row.answer}
              </Text>
            ) : null}
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}
