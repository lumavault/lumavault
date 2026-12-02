import { activeCuesAt, parseWebVtt } from '#/components/player/webvtt'
import { describe, expect, it } from 'vitest'

describe('parseWebVtt', () => {
  it('parses HH:MM:SS.mmm and MM:SS.mmm cues, BOM, CRLF, and cue settings', () => {
    const vtt = [
      '\uFEFFWEBVTT - Sample Track',
      'Kind: captions',
      'Language: en',
      '',
      'NOTE',
      'Ignored comment block',
      '',
      'STYLE',
      '::cue { color: yellow; }',
      '',
      'REGION',
      'id:top width:40%',
      '',
      'cue-1',
      '00:01.500 --> 00:04.250 align:start position:10% line:85%',
      'First line',
      'Second line',
      '',
      '01:02:03.000 --> 01:02:05.500',
      'Hour timestamp',
    ].join('\r\n')

    expect(parseWebVtt(vtt)).toEqual([
      {
        start: 1.5,
        end: 4.25,
        nodes: [
          { type: 'text', text: 'First line' },
          { type: 'br' },
          { type: 'text', text: 'Second line' },
        ],
      },
      {
        start: 3723,
        end: 3725.5,
        nodes: [{ type: 'text', text: 'Hour timestamp' }],
      },
    ])
  })

  it('decodes WebVTT entities without double-decoding', () => {
    const vtt = [
      'WEBVTT',
      '',
      '00:00:01.000 --> 00:00:03.000',
      'A &amp; B &lt;tag&gt; &amp;lt;stay&amp;gt; &nbsp;&lrm;&rlm;',
    ].join('\n')

    expect(parseWebVtt(vtt)).toEqual([
      {
        start: 1,
        end: 3,
        nodes: [
          {
            type: 'text',
            text: 'A & B <tag> &lt;stay&gt; \u00A0\u200E\u200F',
          },
        ],
      },
    ])
  })

  it('keeps i, b, and u formatting and strips all other tags and attributes', () => {
    const vtt = [
      'WEBVTT',
      '',
      '00:00:01.000 --> 00:00:05.000',
      '<v Speaker><i.whisper>Soft <b onclick="alert(1)">bold</b> and <u>underlined</u></i></v>',
      '<c.yellow>Color</c><00:00:02.000> <script>alert(1)</script><img src=x onerror=alert(1)>Safe',
    ].join('\n')

    expect(parseWebVtt(vtt)).toEqual([
      {
        start: 1,
        end: 5,
        nodes: [
          {
            type: 'tag',
            tag: 'i',
            children: [
              { type: 'text', text: 'Soft ' },
              {
                type: 'tag',
                tag: 'b',
                children: [{ type: 'text', text: 'bold' }],
              },
              { type: 'text', text: ' and ' },
              {
                type: 'tag',
                tag: 'u',
                children: [{ type: 'text', text: 'underlined' }],
              },
            ],
          },
          { type: 'br' },
          { type: 'text', text: 'Color' },
          { type: 'text', text: ' ' },
          { type: 'text', text: 'alert(1)' },
          { type: 'text', text: 'Safe' },
        ],
      },
    ])
  })

  it('rejects non-WebVTT input and skips invalid cue timings', () => {
    expect(parseWebVtt('1\n00:00:01,000 --> 00:00:02,000\nHello')).toEqual([])
    const vtt = [
      'WEBVTT',
      '',
      '00:05.000 --> 00:02.000',
      'Backwards',
      '',
      '00:65.000 --> 00:66.000',
      'Bad seconds',
      '',
      '00:01.000 --> 00:02.000',
      'Valid',
    ].join('\n')
    expect(parseWebVtt(vtt)).toHaveLength(1)
    expect(parseWebVtt(vtt)[0]!.nodes).toEqual([
      { type: 'text', text: 'Valid' },
    ])
  })
})

describe('activeCuesAt', () => {
  it('returns overlapping cues in order using [start, end) boundaries', () => {
    const cues = parseWebVtt(
      [
        'WEBVTT',
        '',
        '00:01.000 --> 00:05.000',
        'First',
        '',
        '00:03.000 --> 00:07.000',
        'Second',
      ].join('\n'),
    )

    expect(activeCuesAt(cues, 0.99)).toEqual([])
    expect(activeCuesAt(cues, 1)).toEqual([cues[0]])
    expect(activeCuesAt(cues, 3.5)).toEqual([cues[0], cues[1]])
    expect(activeCuesAt(cues, 5)).toEqual([cues[1]])
    expect(activeCuesAt(cues, 7)).toEqual([])
  })
})
