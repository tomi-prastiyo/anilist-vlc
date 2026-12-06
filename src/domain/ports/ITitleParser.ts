import { ParsedTitle } from '../entities';

/**
 * Port defining anime title & episode extraction.
 */
export interface ITitleParser {
  parse(rawTitle: string, episodeHint?: string): ParsedTitle;
}
