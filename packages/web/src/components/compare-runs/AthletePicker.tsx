import { useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { request } from '@/lib/request';
import { COMPARE_MAX_ATHLETES } from '@shared/run-comparison';
import { Swatch } from './series';

export interface Picked { id: string; name: string }

export function AthletePicker({ organizationId, picked, onChange }: { organizationId: string; picked: Picked[]; onChange: (next: Picked[]) => void }) {
  const [open, setOpen] = useState(false);
  const { data: athletes = [], isError } = useQuery({
    queryKey: ['athletes', organizationId],
    queryFn: () => request<Array<{ id: string; name?: string; fullName?: string }>>(`/api/athletes?organizationId=${encodeURIComponent(organizationId)}`),
  });
  const full = picked.length >= COMPARE_MAX_ATHLETES;
  const remove = (id: string) => onChange(picked.filter(p => p.id !== id));

  return (
    <div className="flex flex-wrap items-center gap-2">
      {picked.map((p, i) => (
        <span key={p.id} className="inline-flex items-center rounded-full border py-1 pl-3 pr-1 text-sm">
          <Swatch index={i} />
          {p.name}
          <button type="button" aria-label={`Remove ${p.name}`} onClick={() => remove(p.id)}
            className="ml-1 inline-flex h-6 w-6 items-center justify-center rounded-full hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </span>
      ))}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" disabled={full}>
            <Plus className="mr-1 h-4 w-4" aria-hidden />
            {full ? `Up to ${COMPARE_MAX_ATHLETES} athletes` : 'Add athlete'}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-72 p-0" align="start">
          {/* The value carries the id to stay unique; match on the name only */}
          <Command filter={(value, search) => (value.split('|')[0].toLowerCase().includes(search.toLowerCase()) ? 1 : 0)}>
            <CommandInput placeholder="Search athletes" />
            <CommandList>
              <CommandEmpty>{isError ? 'Could not load athletes.' : 'No athlete found.'}</CommandEmpty>
              {athletes.map(a => {
                const name = a.name ?? a.fullName ?? a.id;
                const chosen = picked.some(p => p.id === a.id);
                return (
                  <CommandItem key={a.id} value={`${name}|${a.id}`} onSelect={() => {
                    if (chosen) remove(a.id);
                    else if (!full) onChange([...picked, { id: a.id, name }]);
                    setOpen(false);
                  }}>
                    <Check className={`mr-2 h-4 w-4 ${chosen ? 'opacity-100' : 'opacity-0'}`} aria-hidden />
                    {name}
                  </CommandItem>
                );
              })}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}
