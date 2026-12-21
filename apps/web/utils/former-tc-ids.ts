/**
 * The spellings a former TC ID (TestCase.formerTcIds) may be stored in: as a
 * sheet has it, and upper-cased. TC IDs match regardless of case, and a list
 * column cannot be searched that way, so both are asked for.
 */
export function formerIdForms(tcIds: string[]): string[] {
  return [...new Set(tcIds.flatMap((id) => [id, id.toUpperCase()]))];
}
