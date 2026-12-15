/** Canonical academic year and term. Spring belongs to the preceding academic year. */
export function jwxtSemesterKey(raw: string): string {
  const value = raw.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, '')
  const range =
    /^(\d{4})[-–—~至](\d{4})(?:学年)?-?(?:第)?(1|2|一|二|秋(?:季)?|春(?:季)?)(?:学期)?$/u.exec(
      value
    )
  if (range?.[1] && range[2] && Number(range[2]) === Number(range[1]) + 1) {
    return `${range[1]}-${/^[1一秋]/u.test(range[3] ?? '') ? 1 : 2}`
  }
  const season = /^(\d{4})年?([春秋])(?:季)?(?:学期)?$/u.exec(value)
  if (season?.[1]) {
    return season[2] === '秋' ? `${season[1]}-1` : `${Number(season[1]) - 1}-2`
  }
  return value
}
