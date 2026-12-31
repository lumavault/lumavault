import { cinemaBulkDelete } from './cinema-bulk-delete'
import { cinemaCopies } from './cinema-copies'
import { cinemaCopyQueue } from './cinema-copy-queue'
import { cinemaJobClasses } from './cinema-job-classes'
import { cinemaMissingLanguage } from './cinema-missing-language'
import { cinemaMainAudio, cinemaPlayable } from './cinema-playable'
import { cinemaRequests } from './cinema-requests'
import type { SeedScenario } from './context'
import { householdMember } from './household-member'

export {
  seedContextFromEnv,
  type SeedContext,
  type SeedMail,
  type SeedScenario,
} from './context'

/** Every seed scenario by the name make seed SCENARIO=<name> takes. Each is safe to run again. */
export const scenarios = {
  'cinema-bulk-delete': cinemaBulkDelete,
  'cinema-copies': cinemaCopies,
  'cinema-copy-queue': cinemaCopyQueue,
  'cinema-job-classes': cinemaJobClasses,
  'cinema-main-audio': cinemaMainAudio,
  'cinema-missing-language': cinemaMissingLanguage,
  'cinema-playable': cinemaPlayable,
  'cinema-requests': cinemaRequests,
  'household-member': householdMember,
} as const satisfies Record<string, SeedScenario>

export type ScenarioName = keyof typeof scenarios

export function isScenarioName(name: string): name is ScenarioName {
  return Object.hasOwn(scenarios, name)
}
