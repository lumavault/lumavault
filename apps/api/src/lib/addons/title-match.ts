// Compares a title with the ways release names spell it.

const LEADING_ARTICLES: ReadonlySet<string> = new Set(['the', 'a', 'an'])

// Words that may follow a title in a release name: a year, a pixel count, an episode or
// season marker, a bare episode number of two or more digits, or a release word. A single
// digit is left out so Toy Story 2 does not match a request for Toy Story.
const AFTER_TITLE_RE =
  /^(?:(?:19|20)\d{2}|\d{3,4}[pi]|[48]k|uhd|s\d{1,2}(?:e\d{1,4})?|e\d{1,4}|ep\d{1,4}|\d{2,4}|seasons?|complete|extended|unrated|remastered|proper|repack|imax|bluray|web|webrip|webdl|hdtv|dvdrip|hdrip|brrip|bdrip|remux|cam|hdcam|ts|hdts|tc|telesync|telecine|dvdscr|multi|dual)$/

const YEAR_RE = /^(?:19|20)\d{2}$/

// Number words, ordinals and roman numerals with the digits they compare equal to. The
// numerals I, V and X are not here, because each is also a letter or a word.
const NUMBER_WORDS: ReadonlyMap<string, string> = new Map([
  ['zero', '0'],
  ['one', '1'],
  ['two', '2'],
  ['three', '3'],
  ['four', '4'],
  ['five', '5'],
  ['six', '6'],
  ['seven', '7'],
  ['eight', '8'],
  ['nine', '9'],
  ['ten', '10'],
  ['eleven', '11'],
  ['twelve', '12'],
  ['thirteen', '13'],
  ['fourteen', '14'],
  ['fifteen', '15'],
  ['sixteen', '16'],
  ['seventeen', '17'],
  ['eighteen', '18'],
  ['nineteen', '19'],
  ['twenty', '20'],
  ['thirty', '30'],
  ['forty', '40'],
  ['fifty', '50'],
  ['sixty', '60'],
  ['seventy', '70'],
  ['eighty', '80'],
  ['ninety', '90'],
  ['hundred', '100'],
  ['first', '1st'],
  ['second', '2nd'],
  ['third', '3rd'],
  ['fourth', '4th'],
  ['fifth', '5th'],
  ['sixth', '6th'],
  ['seventh', '7th'],
  ['eighth', '8th'],
  ['ninth', '9th'],
  ['tenth', '10th'],
  ['eleventh', '11th'],
  ['twelfth', '12th'],
  ['thirteenth', '13th'],
  ['ii', '2'],
  ['iii', '3'],
  ['iv', '4'],
  ['vi', '6'],
  ['vii', '7'],
  ['viii', '8'],
  ['ix', '9'],
  ['xi', '11'],
  ['xii', '12'],
  ['xiii', '13'],
  ['xiv', '14'],
  ['xv', '15'],
  ['xvi', '16'],
  ['xvii', '17'],
  ['xviii', '18'],
  ['xix', '19'],
  ['xx', '20'],
])

// A single I, V or X is a numeral only as the last word of a title, so V for Vendetta and
// X-Men keep their letters. Each maps to the other way of writing it.
const LAST_WORD_NUMERALS: ReadonlyMap<string, string> = new Map([
  ['i', '1'],
  ['v', '5'],
  ['x', '10'],
  ['1', 'i'],
  ['5', 'v'],
  ['10', 'x'],
])

// Compared as v, the shortest way to write them.
const VERSUS_WORDS: ReadonlySet<string> = new Set(['vs', 'versus'])

// Before a number, these may be written on one side and left out on the other.
const PART_WORDS: ReadonlySet<string> = new Set([
  'part',
  'pt',
  'chapter',
  'ch',
  'volume',
  'vol',
])
// Larger numbers after a part word belong to the name, as in Chapter 27.
const PART_NUMBER = '(?:[1-9]|1\\d|20)'
const PART_NUMBER_RE = new RegExp(`^${PART_NUMBER}$`)
// A part word written onto its number, as in Part2 or Pt1.
const JOINED_PART_RE = new RegExp(
  `^(?:${[...PART_WORDS].join('|')})(${PART_NUMBER})$`,
)

const NUMBER_RE = /^\d+$/
const ENDS_IN_DIGIT_RE = /\d$/
const SINGLE_LETTER_RE = /^\p{L}$/u
// A word of two or more characters with a letter in it, so not a number or a lone numeral.
const REAL_WORD_RE = /\p{L}.|.\p{L}/u

// The spellings both sides are compared in. Written keeps every word as it stands. Numbers
// writes numbers and versus one way. Short also leaves out the word and, and a part word
// before a number, so they may be missing on either side.
const SPELLINGS = ['written', 'numbers', 'short'] as const
type Spelling = (typeof SPELLINGS)[number]

/** One way to write a title, as the words a release name is compared against. */
export interface TitleForm {
  words: string[]
  /** The spelling a release name is put in before it is compared with these words. */
  spelling: Spelling
}

// A word in its compared spelling, with its place among the words as written.
interface Spelled {
  text: string
  at: number
}

/** Lower-case words without accents or apostrophes, so "Amélie's" and "Amelies" compare equal. */
export function words(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
}

/**
 * The ways to write a title that a release name may use, without a leading article. The
 * first keeps the title as written, so a name that spells it out always matches. A title
 * with no words has none.
 */
export function titleForms(title: string): TitleForm[] {
  const all = words(title)
  // The a of A.I. is an initial, not an article.
  const startsWithInitials =
    all[0] === 'a' && SINGLE_LETTER_RE.test(all[1] ?? '')
  const named =
    all.length > 1 && LEADING_ARTICLES.has(all[0] ?? '') && !startsWithInitials
      ? all.slice(1)
      : all
  if (named.length === 0) {
    return []
  }
  const forms: TitleForm[] = []
  for (const spelling of SPELLINGS) {
    const form = spell(named, spelling).map((word) => word.text)
    // A respelled title must keep a real word, or Part One would match any name with a 1
    // in it and V would match Versus. A title of nothing but numbers is the exception, so
    // Nine and 9 stay one name.
    const keepsWord = form.some((word) => REAL_WORD_RE.test(word))
    const onlyNumbers =
      spelling === 'numbers' && form.every((word) => NUMBER_RE.test(word))
    if (spelling !== 'written' && !keepsWord && !onlyNumbers) {
      continue
    }
    forms.push({ words: form, spelling })
    const numeral =
      form.length > 1
        ? LAST_WORD_NUMERALS.get(form[form.length - 1] ?? '')
        : undefined
    if (numeral) {
      forms.push({ words: [...form.slice(0, -1), numeral], spelling })
    }
  }
  return forms
}

/**
 * True when the words of a release name carry the title, followed by a year that fits, an
 * episode, a quality word, or nothing. The word after the title is judged as written, so
 * Thirteen there is not the number 13.
 */
export function namesTitle(
  got: string[],
  forms: readonly TitleForm[],
  year: number | null,
): boolean {
  return forms.some((form) =>
    spans(spell(got, form.spelling), form.words).some(
      ([first, last]) =>
        mayFollowTitle(got[last + 1], year) && !endsTagNumber(form, got, first),
    ),
  )
}

/** The words left once every place that spells the title is taken out. */
export function withoutTitle(
  all: string[],
  forms: readonly TitleForm[],
): string[] {
  const skip = new Set<number>()
  for (const form of forms) {
    for (const [first, last] of spans(spell(all, form.spelling), form.words)) {
      for (let i = first; i <= last; i++) {
        skip.add(i)
      }
    }
  }
  return all.filter((_, i) => !skip.has(i))
}

// A title of nothing but numbers, respelled from its words, is not the end of a number
// the release writes with a point. So The One is not the 1 of a 7.1 audio tag.
function endsTagNumber(form: TitleForm, got: string[], first: number): boolean {
  return (
    form.spelling !== 'written' &&
    NUMBER_RE.test(got[first] ?? '') &&
    ENDS_IN_DIGIT_RE.test(got[first - 1] ?? '') &&
    form.words.every((word) => NUMBER_RE.test(word))
  )
}

function mayFollowTitle(
  word: string | undefined,
  year: number | null,
): boolean {
  return (
    word === undefined || (AFTER_TITLE_RE.test(word) && yearFits(word, year))
  )
}

// Release names carry IMDb's year, the first showing anywhere. A festival premiere can put
// that a year before TMDB's release date, never after it.
function yearFits(word: string, year: number | null): boolean {
  if (year === null || !YEAR_RE.test(word)) {
    return true
  }
  const named = Number(word)
  return named === year || named === year - 1
}

function spell(raw: string[], spelling: Spelling): Spelled[] {
  const texts =
    spelling === 'written'
      ? raw
      : raw.map(
          (word) =>
            NUMBER_WORDS.get(word) ?? (VERSUS_WORDS.has(word) ? 'v' : word),
        )
  const spelled: Spelled[] = []
  texts.forEach((text, at) => {
    if (spelling !== 'short') {
      spelled.push({ text, at })
    } else if (!isOptional(text, texts[at + 1])) {
      spelled.push({ text: text.replace(JOINED_PART_RE, '$1'), at })
    }
  })
  return spelled
}

function isOptional(word: string, next: string | undefined): boolean {
  if (word === 'and') {
    return true
  }
  return (
    PART_WORDS.has(word) &&
    next !== undefined &&
    (PART_NUMBER_RE.test(next) || LAST_WORD_NUMERALS.has(next))
  )
}

// Every place the wanted words stand in the spelled words, as the first and last place among
// the words as written. The two sides may join or split their words differently.
function spans(got: Spelled[], wanted: string[]): Array<[number, number]> {
  const target = wanted.join('')
  const found: Array<[number, number]> = []
  got.forEach((first, start) => {
    let joined = ''
    for (let end = start; end < got.length; end++) {
      const last = got[end]
      if (!last) {
        break
      }
      joined += last.text
      if (!target.startsWith(joined)) {
        break
      }
      if (joined.length === target.length) {
        const texts = got.slice(start, end + 1).map((word) => word.text)
        if (joinsAllowed(texts, wanted)) {
          found.push([first.at, last.at])
        }
        break
      }
    }
  })
  return found
}

// Words of a release name that the title writes as one word are never a run of single
// letters, so S.H.I.E.L.D. is not Shield, and never two numbers, so 7.1 is not 71. Both
// sides spell the same letters, so a word break is known by how many letters come before it.
function joinsAllowed(got: string[], wanted: string[]): boolean {
  const titleBreaks = new Set<number>()
  let length = 0
  for (const word of wanted) {
    length += word.length
    titleBreaks.add(length)
  }
  length = 0
  return got.every((word, i) => {
    length += word.length
    const next = got[i + 1]
    return (
      next === undefined ||
      titleBreaks.has(length) ||
      !(both(SINGLE_LETTER_RE, word, next) || both(NUMBER_RE, word, next))
    )
  })
}

function both(re: RegExp, a: string, b: string): boolean {
  return re.test(a) && re.test(b)
}
