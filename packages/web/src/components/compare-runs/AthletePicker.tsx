import { useRef, useState } from 'react';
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
  const { data: athletes = [], isError, isLoading } = useQuery({
    queryKey: ['athletes', organizationId],
    queryFn: () => request<Array<{ id: string; name?: string; fullName?: string }>>(`/api/athletes?organizationId=${encodeURIComponent(organizationId)}`),
  });
  const full = picked.length >= COMPARE_MAX_ATHLETES;
  const addButton = useRef<HTMLButtonElement>(null);
  const [said, setSaid] = useState('');
  const remove = (id: string) => {
    setSaid(`${picked.find(p => p.id === id)?.name} removed`);
    onChange(picked.filter(p => p.id !== id));
    // The chip's button is about to unmount
    addButton.current?.focus();
  };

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
      <span role="status" className="sr-only">{said}</span>
      <Popover open={open} onOpenChange={o => setOpen(o && !full)}>
        <PopoverTrigger asChild>
          <Button ref={addButton} variant="outline" size="sm" aria-disabled={full}>
            <Plus className="mr-1 h-4 w-4" aria-hidden />
            {full ? `Up to ${COMPARE_MAX_ATHLETES} athletes` : 'Add athlete'}
          </Button>
        </PopoverTrigger>
        <PopoverContent aria-label="Add athlete" className="w-72 p-0" align="start">
          {/* The value carries the id to stay unique; match on the name only */}
          <Command label="Search athletes" filter={(value, search) => (value.split('|')[0].toLowerCase().includes(search.toLowerCase()) ? 1 : 0)}>
            <CommandInput placeholder="Search athletes" />
            <CommandList aria-label="Athletes">
              <CommandEmpty>
                <span role="status">{isError ? 'Could not load athletes.' : isLoading ? 'Loading athletes...' : 'No athlete found.'}</span>
              </CommandEmpty>
              {athletes.map(a => {
                const name = a.name ?? a.fullName ?? a.id;
                const chosen = picked.some(p => p.id === a.id);
                return (
                  <CommandItem key={a.id} value={`${name}|${a.id}`} className="data-[selected=true]:text-foreground" onSelect={() => {
                    if (chosen) remove(a.id);
                    else if (!full) { setSaid(`${name} added`); onChange([...picked, { id: a.id, name }]); }
                    setOpen(false);
                  }}>
                    <Check className={`mr-2 h-4 w-4 ${chosen ? 'opacity-100' : 'opacity-0'}`} aria-hidden />
                    {name}
                    {chosen && <span className="sr-only">, selected</span>}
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
