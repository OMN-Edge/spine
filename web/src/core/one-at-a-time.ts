/**
 * Work that must not overlap, run in the order it was asked for: each piece starts once every piece asked for before it has ended, whether it
 * ended well or not. The core changes its list of people this way (reading it again, adding a person, dropping one): a reading of the list that
 * started before a person was added would otherwise end after it, and put back the list as it was before them (the person's page, opened in
 * between, found nobody and went back to the list).
 */
export function oneAtATime(): <T>(work: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return work => {
    const run = last.catch(() => undefined).then(work);
    last = run.catch(() => undefined);
    return run;
  };
}
