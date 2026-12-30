/** Shared shell of the dashboard ranking cards (LeaderboardWidget, MostImprovedCard) */
import type { ReactNode } from "react";
import { AlertCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface RankingCardProps {
  title: string;
  scopeLabel?: string;
  testId?: string;
  children: ReactNode;
}

export function RankingCard({ title, scopeLabel, testId, children }: RankingCardProps) {
  return (
    <Card data-testid={testId}>
      <CardHeader className="pb-3">
        <h3 className="text-lg font-semibold text-gray-900">{title}</h3>
        {scopeLabel && (
          <p className="text-sm text-gray-500">{scopeLabel}</p>
        )}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

export function RankingError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex items-center justify-center flex-col py-8 text-center">
      <AlertCircle className="h-12 w-12 text-red-500 mb-3" />
      <p className="text-sm text-gray-600 mb-4">
        {message}
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RefreshCw className="h-4 w-4 mr-2" />
        Retry
      </Button>
    </div>
  );
}

export function RankingEmpty({ icon, title, hint }: { icon: ReactNode; title: string; hint: string }) {
  return (
    <div className="flex items-center justify-center flex-col py-8 text-center">
      {icon}
      <p className="text-sm font-medium text-gray-900 mb-1">
        {title}
      </p>
      <p className="text-xs text-gray-500">
        {hint}
      </p>
    </div>
  );
}

interface RankingMetricSelectProps {
  metrics: Array<{ code: string; label: string }>;
  value: string;
  onChange: (code: string) => void;
}

export function RankingMetricSelect({ metrics, value, onChange }: RankingMetricSelectProps) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-48">
        <SelectValue placeholder="Select metric" />
      </SelectTrigger>
      <SelectContent>
        {metrics.map((metric) => (
          <SelectItem key={metric.code} value={metric.code}>
            {metric.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
