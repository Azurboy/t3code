import { ChevronDownIcon } from "lucide-react";
import { useState, type ComponentProps, type ReactNode } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function SidebarFolderRow({
  icon,
  label,
  expanded,
  children,
  count,
  hoverActions,
  action,
  ...buttonProps
}: Omit<ComponentProps<"button">, "className" | "type" | "aria-expanded"> & {
  icon: ReactNode;
  label: string;
  expanded?: boolean | undefined;
  count?: ReactNode;
  hoverActions?: ReactNode;
  action?: ReactNode;
}) {
  const [cutOffName, setCutOffName] = useState<string | null>(null);
  return (
    <div className="group/folder grid h-8 grid-cols-[minmax(0,1fr)_auto_auto] items-center rounded-(--control-radius) hover:bg-sidebar-row-hover focus-within:bg-sidebar-row-hover">
      {/* The full row toggles. Sibling actions size its middle column without nesting buttons. */}
      <button
        {...buttonProps}
        type="button"
        aria-expanded={expanded}
        className="col-span-full row-start-1 grid h-full cursor-pointer grid-cols-subgrid items-center rounded-(--control-radius) text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60 [&[draggable=true]]:cursor-grab data-thread-move-over:bg-sidebar-row-hover data-thread-move-over:ring-1 data-thread-move-over:ring-inset data-thread-move-over:ring-primary/70"
      >
        <span className="flex min-w-0 items-center gap-2.5 ps-(--sidebar-row-content-inset) pe-2">
          {icon}
          <SharedTooltipTrigger
            render={
              <span
                ref={(name) => {
                  if (name === null) return;
                  return observeResize(name, () =>
                    setCutOffName(name.scrollWidth > name.clientWidth ? label : null),
                  );
                }}
                className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90"
                dir={textDirection(label)}
              />
            }
            label={label}
            align="start"
            disabled={cutOffName !== label}
          >
            {label}
          </SharedTooltipTrigger>
          {children}
          {count != null ? (
            <span className="shrink-0 text-xs tabular-nums text-sidebar-muted-foreground group-hover/folder:hidden group-focus-within/folder:hidden pointer-coarse:hidden">
              {count}
            </span>
          ) : null}
        </span>
        {expanded !== undefined ? (
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "col-start-3 ms-0.5 me-(--sidebar-row-content-inset) size-3 text-sidebar-muted-foreground transition-transform",
              !expanded && "-rotate-90 rtl:rotate-90",
            )}
          />
        ) : null}
      </button>
      <div
        className={cn(
          "col-start-2 row-start-1 flex items-center",
          expanded === undefined && "me-1",
        )}
      >
        <div className="flex w-0 items-center justify-end gap-0.5 opacity-0 group-hover/folder:w-auto group-hover/folder:opacity-100 group-focus-within/folder:w-auto group-focus-within/folder:opacity-100 pointer-coarse:w-auto pointer-coarse:opacity-100">
          {hoverActions}
        </div>
        {action}
      </div>
    </div>
  );
}
