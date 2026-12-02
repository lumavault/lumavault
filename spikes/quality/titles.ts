import type { AddonStreamTarget } from '../../apps/api/src/lib/addons/index.ts'

export interface SpikeTitle {
  label: string
  group: 'new_movie' | 'old_movie' | 'episode' | 'anime' | 'indian'
  target: AddonStreamTarget
}

const movie = (imdbId: string) => ({ kind: 'movie', imdbId }) as const
const ep = (imdbId: string, season: number, episode: number) =>
  ({ kind: 'series', imdbId, season, episode }) as const

// Agreed with the user for LUM-156. IDs are checked against returned filenames.
export const TITLES: SpikeTitle[] = [
  { label: 'Oppenheimer (2023)', group: 'new_movie', target: movie('tt15398776') },
  { label: 'Barbie (2023)', group: 'new_movie', target: movie('tt1517268') },
  { label: 'Poor Things (2023)', group: 'new_movie', target: movie('tt14230458') },
  { label: 'Godzilla Minus One (2023)', group: 'new_movie', target: movie('tt23289160') },
  { label: 'Dune: Part Two (2024)', group: 'new_movie', target: movie('tt15239678') },
  { label: 'Inside Out 2 (2024)', group: 'new_movie', target: movie('tt22022452') },
  { label: 'Deadpool & Wolverine (2024)', group: 'new_movie', target: movie('tt6263850') },
  { label: 'Anora (2024)', group: 'new_movie', target: movie('tt28607951') },
  { label: 'Nosferatu (1922)', group: 'old_movie', target: movie('tt0013442') },
  { label: 'The General (1926)', group: 'old_movie', target: movie('tt0017925') },
  { label: 'Metropolis (1927)', group: 'old_movie', target: movie('tt0017136') },
  { label: 'His Girl Friday (1940)', group: 'old_movie', target: movie('tt0032599') },
  { label: 'Charade (1963)', group: 'old_movie', target: movie('tt0056923') },
  { label: 'Night of the Living Dead (1968)', group: 'old_movie', target: movie('tt0063350') },
  { label: 'Breaking Bad S1E1', group: 'episode', target: ep('tt0903747', 1, 1) },
  { label: 'Breaking Bad S5E14', group: 'episode', target: ep('tt0903747', 5, 14) },
  { label: 'The Office S2E1', group: 'episode', target: ep('tt0386676', 2, 1) },
  { label: 'Game of Thrones S8E3', group: 'episode', target: ep('tt0944947', 8, 3) },
  { label: 'The Last of Us S1E1', group: 'episode', target: ep('tt3581920', 1, 1) },
  { label: 'Shogun S1E1', group: 'episode', target: ep('tt2788316', 1, 1) },
  { label: 'Spirited Away (2001)', group: 'anime', target: movie('tt0245429') },
  { label: 'Your Name (2016)', group: 'anime', target: movie('tt5311514') },
  { label: 'Attack on Titan S1E1', group: 'anime', target: ep('tt2560140', 1, 1) },
  { label: 'Frieren S1E1', group: 'anime', target: ep('tt22248376', 1, 1) },
  { label: 'RRR (2022)', group: 'indian', target: movie('tt8178634') },
  { label: '3 Idiots (2009)', group: 'indian', target: movie('tt1187043') },
  { label: 'Sacred Games S1E1', group: 'indian', target: ep('tt6077448', 1, 1) },
  { label: 'Panchayat S1E1', group: 'indian', target: ep('tt12004706', 1, 1) },
]
