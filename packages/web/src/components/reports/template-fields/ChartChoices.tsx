import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { runLevel, type ChartRunDetail, type RunLevel, type RunSection } from "@shared/report-charts";
import type { ChartItem, ChartItemKey } from "./chart-items";

const RUN_LEVEL_LABEL: Record<RunLevel, string> = { off: "Off", summary: "Summary", full: "Every run" };
// Flying has no run list yet, so no Every run
const RUN_LEVELS_BY_SECTION: Record<RunSection, readonly RunLevel[]> = {
  sprintRuns: ["off", "summary", "full"],
  flyRuns: ["off", "summary"],
};
const RUN_HINT: Record<RunSection, string> = {
  sprintRuns: "Summary: best and change tiles. Every run: adds the run table.",
  flyRuns: "Summary: best and PR tiles per run-in.",
};
const isRunSection = (key: ChartItemKey): key is RunSection => key === "sprintRuns" || key === "flyRuns";

interface ChartChoicesProps {
  items: ReadonlyArray<ChartItem>;
  value: (Partial<Record<ChartItemKey, boolean>> & ChartRunDetail) | undefined;
  onChange: (key: ChartItemKey, checked: boolean) => void;
  /** Sprint and Flying runs pick a level (Off / Summary / Every run) instead of a checkbox */
  onLevelChange: (key: RunSection, level: RunLevel) => void;
  /** A disabled chart shows unchecked */
  isDisabled?: (key: ChartItemKey) => boolean;
  /** Keeps checkbox ids unique when team and individual choices share a page. Default ids are `chart-<key>`. */
  idPrefix?: string;
}

export function ChartChoices({ items, value, onChange, onLevelChange, isDisabled, idPrefix }: ChartChoicesProps) {
  return (
    <>
      {items.map(([key, title, desc]) => {
        const id = `${idPrefix ? `${idPrefix}-` : ""}chart-${key}`;
        if (isRunSection(key)) {
          // Callers pass a fully resolved charts object. An absent key means ON (mirroring the checkbox default
          // below) and then resolves to the LEGACY level (sprint Every run, flying Summary), never Off.
          // So an old template with sprint runs on and no level shows Every run, and the public-link warning, on load: the intended legacy nudge.
          const effectiveOn = value?.[key] ?? true;
          const level = runLevel({ ...value, [key]: effectiveOn }, key);
          // A stored flying 'full' (API or old template) shows as Summary, which is what it renders
          const shown = level === "full" && key === "flyRuns" ? "summary" : level;
          const hintId = `${id}-hint`;
          const warningId = `${id}-warning`;
          return (
            <div key={key} className="grid gap-y-1">
              <span id={id} className="font-medium">{title}</span>
              <p className="text-sm text-muted-foreground">{desc}</p>
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                className="justify-start"
                value={shown}
                onValueChange={(v) => v && onLevelChange(key, v as RunLevel)}
                aria-labelledby={id}
                aria-describedby={shown === "full" ? `${hintId} ${warningId}` : hintId}
              >
                {RUN_LEVELS_BY_SECTION[key].map((v) => (
                  <ToggleGroupItem key={v} value={v}>{RUN_LEVEL_LABEL[v]}</ToggleGroupItem>
                ))}
              </ToggleGroup>
              <p id={hintId} className="text-sm text-muted-foreground">{RUN_HINT[key]}</p>
              {shown === "full" && (
                <p id={warningId} role="status" className="text-sm text-amber-700 dark:text-amber-400">
                  Public links to this report will show every run.
                </p>
              )}
            </div>
          );
        }
        const disabled = isDisabled?.(key) ?? false;
        return (
          <div key={key} className="flex items-start gap-x-2">
            <Checkbox
              id={id}
              checked={!disabled && (value?.[key] ?? true)}
              disabled={disabled}
              onCheckedChange={(v) => onChange(key, v as boolean)}
              className="mt-1"
            />
            <div>
              <Label htmlFor={id} className="cursor-pointer font-medium">{title}</Label>
              <p className="text-sm text-muted-foreground">{desc}</p>
            </div>
          </div>
        );
      })}
    </>
  );
}
