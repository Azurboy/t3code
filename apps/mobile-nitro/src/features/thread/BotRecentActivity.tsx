import { useAtomValue } from "@effect/atom-react";
import { botActivityRequest, recentBotActivity } from "@t3tools/client-runtime/bot-chats";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import { useThreadInspectorPreviewOpener } from "./threadInspectorContext.ts";

export function BotRecentActivity({ home }: { home: ScopedThreadRef }) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const openInspector = useThreadInspectorPreviewOpener();
  const [expanded, setExpanded] = useState(false);
  const response = useAtomValue(orchestrationEnvironment.threadSearch(botActivityRequest(home)));
  const activity = recentBotActivity(response, home.threadId, useNowMinuteMs());
  if (activity.length === 0) return null;
  return (
    <View layout={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 4 }}>
      <Pressable
        disabled={activity.length === 1}
        onPress={() => setExpanded(!expanded)}
        layout={{ height: 44, flexDirection: "row", alignItems: "center", gap: 4 }}
      >
        <Text fontSize={12} color={theme.muted}>
          {m(msg("Activity"))}
        </Text>
        {activity.length > 1 ? (
          <Icon name={expanded ? "chevron.up" : "chevron.down"} size={12} color={theme.muted} />
        ) : null}
      </Pressable>
      <ScrollView layout={{ flex: 1, height: expanded ? Math.min(3, activity.length) * 44 : 44 }}>
        <ScrollViewContent>
          {(expanded ? activity : activity.slice(0, 1)).map((row) => (
            <Pressable
              key={row.threadId}
              layout={{ height: 44, justifyContent: "center" }}
              onPress={() => {
                const target = {
                  environmentId: home.environmentId,
                  threadId: row.threadId,
                  title: row.title,
                };
                if (openInspector !== null) openInspector({ type: "thread", ...target });
                else navigation.push("Thread", { ...target, subtitle: "" });
              }}
            >
              <Text numberOfLines={1} fontSize={14} fontWeight="medium" color={theme.foreground}>
                {row.title || row.question}
              </Text>
              {row.answer ? (
                <Text numberOfLines={1} fontSize={12} color={theme.muted}>
                  {row.answer}
                </Text>
              ) : null}
            </Pressable>
          ))}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}
