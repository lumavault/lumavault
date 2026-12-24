import { parseCuePayload } from '#/components/player/webvtt'
import { describe, expect, it } from 'vitest'

describe('parseCuePayload', () => {
  it('decodes WebVTT entities without double-decoding', () => {
    expect(
      parseCuePayload(
        'A &amp; B &lt;tag&gt; &amp;lt;stay&amp;gt; &nbsp;&lrm;&rlm;',
      ),
    ).toEqual([
      {
        type: 'text',
        text: 'A & B <tag> &lt;stay&gt;  ‎‏',
      },
    ])
  })

  it('keeps i, b, and u formatting and strips all other tags and attributes', () => {
    const payload = [
      '<v Speaker><i.whisper>Soft <b onclick="alert(1)">bold</b> and <u>underlined</u></i></v>',
      '<c.yellow>Color</c><00:00:02.000> <script>alert(1)</script><img src=x onerror=alert(1)>Safe',
    ].join('\n')

    expect(parseCuePayload(payload)).toEqual([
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
    ])
  })
})
