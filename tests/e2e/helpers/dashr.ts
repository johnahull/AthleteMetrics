/** A DashR export with one Flying 20 row per run: 20 yd run-in, a gate at 10, Final Time over the 20 yd */
export function dashrFlying20Csv(firstName: string, lastName: string, runs: Array<{ at: string; split: number; final: number }>): string {
  const header =
    'Date,First Name,Middle Name,Last Name,Type,Lane ID,Units,Start Distance,Split Time 1,Split Distance 1,Split Speed 1,Start Time 2,Split Distance 2,Split Speed 2,Start Time 3,Split Distance 3,Split Speed 3,Start Time 4,Split Distance 4,Split Speed 4,Start Time 5,Split Distance 5,Split Speed 5,Start Time 6,Split Distance 6,Split Speed 6,Final Time,Final Distance,Final Speed,Jump Distance,Reaction Time,Direction,Weight,Reps,1 RM,Lap Time 1,Lap Time 2,Lap Time 3,Lap Time 4,Lap Time 5,Lap Time 6,Lap Time 7,Lap Time 8,Lap Time 9,RAST Time 1,RAST Time 2,RAST Time 3,RAST Time 4,RAST Time 5,RAST Time 6,Average RSI,Max RSI,RSI,Speed Ratio,Symmetry Score,MultiPlanar Plyometric Index,Custom Event Results';
  const lines = runs.map(({ at, split, final }) => {
    const cols = Array<string>(57).fill('');
    Object.assign(cols, {
      0: at, 1: firstName, 3: lastName, 4: 'Flying', 6: 'Imperial',
      7: '20', 8: split.toFixed(6), 9: '10', 26: final.toFixed(6), 27: '20',
    });
    return cols.join(',');
  });
  return `${header}\n${lines.join('\n')}\n`;
}
