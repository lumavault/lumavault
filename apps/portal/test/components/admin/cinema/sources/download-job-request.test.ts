import { create } from '@bufbuild/protobuf'
import {
  DownloadJobKind,
  DownloadJobSchema,
  QualityPreset,
  RedownloadReason,
  RequestMode,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  audioLabel,
  qualityTargetLabel,
  requestSummary,
  requestTypeDetail,
  requestTypeLabel,
} from '#/components/admin/cinema/sources/download-job-request'
import { describe, expect, it } from 'vitest'

describe('download job request labels', () => {
  it('names a request by its mode and an automatic job by its kind', () => {
    expect(
      requestTypeLabel(
        create(DownloadJobSchema, {
          kind: DownloadJobKind.REQUEST,
          mode: RequestMode.ASAP,
        }),
      ),
    ).toBe('Play now')
    expect(
      requestTypeLabel(
        create(DownloadJobSchema, { kind: DownloadJobKind.REQUEST }),
      ),
    ).toBe('Download')
    const redownload = create(DownloadJobSchema, {
      kind: DownloadJobKind.REDOWNLOAD,
      mode: RequestMode.WHEN_READY,
      redownloadReason: RedownloadReason.MISSING_AUDIO,
    })
    expect(requestTypeLabel(redownload)).toBe('Automatic re-download')
    expect(requestTypeDetail(redownload)).toBe(
      'Automatic re-download, missing audio language',
    )
  })

  it('names the quality target once the job is ranked', () => {
    expect(qualityTargetLabel(create(DownloadJobSchema, {}))).toBe('')
    expect(
      qualityTargetLabel(
        create(DownloadJobSchema, {
          targetPreset: QualityPreset.QUALITY_PRESET_4K,
        }),
      ),
    ).toBe('4K')
  })

  it('names the audio language, the original one, and a fallback', () => {
    expect(audioLabel(create(DownloadJobSchema, {}))).toBe('Original language')
    expect(
      audioLabel(create(DownloadJobSchema, { originalLanguage: 'ja' })),
    ).toBe('Japanese (original)')
    expect(
      audioLabel(
        create(DownloadJobSchema, {
          audioLanguage: 'hi',
          requestedAudioLanguage: 'hi',
        }),
      ),
    ).toBe('Hindi')
    expect(
      audioLabel(
        create(DownloadJobSchema, {
          audioLanguage: 'en',
          requestedAudioLanguage: 'hi',
        }),
      ),
    ).toBe('English (no Hindi release found)')
    // A fallback to the title's original language, which is stored as no language.
    expect(
      audioLabel(
        create(DownloadJobSchema, {
          requestedAudioLanguage: 'hi',
          originalLanguage: 'te',
        }),
      ),
    ).toBe('Telugu (no Hindi release found)')
  })

  it('sums a job up in one line, leaving out what it has not got', () => {
    expect(
      requestSummary(
        create(DownloadJobSchema, {
          kind: DownloadJobKind.REQUEST,
          mode: RequestMode.ASAP,
          targetPreset: QualityPreset.QUALITY_PRESET_PLAY_NOW,
          audioLanguage: 'en',
          requestedAudioLanguage: 'hi',
          originalLanguage: 'en',
          requesterNames: ['Ada', 'Bo'],
        }),
      ),
    ).toBe(
      'Play now · Watchable floor · English (no Hindi release found) · Ada, Bo',
    )
    // The original language is the default, so the line does not repeat it.
    expect(
      requestSummary(
        create(DownloadJobSchema, {
          kind: DownloadJobKind.UPGRADE,
          originalLanguage: 'en',
        }),
      ),
    ).toBe('Automatic upgrade')
  })
})
