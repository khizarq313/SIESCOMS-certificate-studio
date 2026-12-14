import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  Certificate,
  DEFAULT_SIGNATORY_NAME,
  DEFAULT_SIGNATORY_TITLE,
  DEFAULT_SECOND_SIGNATORY_NAME,
  DEFAULT_SECOND_SIGNATORY_TITLE,
  DesignSchema,
  FIELD_PRESETS,
  designFromTemplate,
  makeField,
  matchDetectedName,
  mergeTextFragments,
  migrateDefaultSignatory,
  templateById,
  type FieldItem,
} from '@siescoms/certificate';

describe('default signatory and saved design migration', () => {
  it('uses Dr. Madhavi Dhole / Director as the default signatory presets', () => {
    expect(DEFAULT_SIGNATORY_NAME).toBe('Dr. Madhavi Dhole');
    expect(DEFAULT_SIGNATORY_TITLE).toBe('Director');
    expect(FIELD_PRESETS.authority_name.sample).toBe('Dr. Madhavi Dhole');
    expect(FIELD_PRESETS.authority_designation.sample).toBe('Director');
    expect(DEFAULT_SECOND_SIGNATORY_NAME).toBe('Dr. Neha Chopade');
    expect(DEFAULT_SECOND_SIGNATORY_TITLE).toBe('HOD (Head Of Department) of MCA');

    const L = templateById('classic');
    const nameField = makeField('authority_name', 110, 494, L) as FieldItem;
    const titleField = makeField('authority_designation', 110, 514, L) as FieldItem;
    expect(nameField.defaultValue).toBe('Dr. Madhavi Dhole');
    expect(titleField.defaultValue).toBe('Director');
  });

  it('migrates old default signatory on saved designs without overwriting custom values', () => {
    const L = templateById('classic');
    const d = designFromTemplate('classic', false, 'Saved');

    const n1 = makeField('authority_name', 110, 494, L) as FieldItem;
    n1.defaultValue = 'Dr. Meera Iyer';
    const d1 = makeField('authority_designation', 110, 514, L) as FieldItem;
    d1.defaultValue = 'Head of Department';

    const n2 = makeField('authority_name', 350, 494, L) as FieldItem;
    n2.key = 'authority_name_2';
    n2.defaultValue = DEFAULT_SIGNATORY_NAME;
    const d2 = makeField('authority_designation', 350, 514, L) as FieldItem;
    d2.key = 'authority_designation_2';
    d2.defaultValue = DEFAULT_SIGNATORY_TITLE;

    const n3 = makeField('authority_name', 580, 494, L) as FieldItem;
    n3.key = 'authority_name_3';
    n3.defaultValue = 'Prof. Custom Name'; // custom name
    const d3 = makeField('authority_designation', 580, 514, L) as FieldItem;
    d3.key = 'authority_designation_3';
    d3.defaultValue = 'Head of Department'; // should NOT change because n3 is custom

    d.items.push(n1, d1, n2, d2, n3, d3);

    const migrated = migrateDefaultSignatory(d);
    const byKey = new Map(
      migrated.items.filter((i): i is FieldItem => i.kind === 'field').map((f) => [f.key, f]),
    );

    expect(byKey.get('authority_name')?.defaultValue).toBe('Dr. Madhavi Dhole');
    expect(byKey.get('authority_designation')?.defaultValue).toBe('Director');

    expect(byKey.get('authority_name_2')?.defaultValue).toBe(DEFAULT_SECOND_SIGNATORY_NAME);
    expect(byKey.get('authority_designation_2')?.defaultValue).toBe(DEFAULT_SECOND_SIGNATORY_TITLE);

    expect(byKey.get('authority_name_3')?.defaultValue).toBe('Prof. Custom Name');
    expect(byKey.get('authority_designation_3')?.defaultValue).toBe('Head of Department');

    const customTitleDesign = designFromTemplate('classic', false, 'Custom second title');
    const defaultSecondName = makeField('authority_name', 350, 494, L) as FieldItem;
    defaultSecondName.key = 'authority_name_2';
    const customSecondTitle = makeField('authority_designation', 350, 514, L) as FieldItem;
    customSecondTitle.key = 'authority_designation_2';
    customSecondTitle.defaultValue = 'Dean of Studies';
    customTitleDesign.items.push(defaultSecondName, customSecondTitle);

    const customTitleMigrated = migrateDefaultSignatory(customTitleDesign);
    const customTitleFields = customTitleMigrated.items.filter(
      (i): i is FieldItem => i.kind === 'field',
    );
    expect(customTitleFields.find((f) => f.key === 'authority_name_2')?.defaultValue).toBe(
      DEFAULT_SECOND_SIGNATORY_NAME,
    );
    expect(customTitleFields.find((f) => f.key === 'authority_designation_2')?.defaultValue).toBe(
      'Dean of Studies',
    );
  });
});

describe('text field bgColor schema and rendering', () => {
  it('preserves bgColor through DesignSchema.parse', () => {
    const d = designFromTemplate('classic', false, 'With bgColor');
    const rec = makeField('recipient_name', 211, 250, templateById('classic')) as FieldItem;
    rec.style.bgColor = '#F7F3EA';
    d.items.push(rec);

    const parsed = DesignSchema.parse(d);
    const parsedRec = parsed.items.find(
      (i): i is FieldItem => i.kind === 'field' && i.type === 'recipient_name',
    );
    expect(parsedRec?.style.bgColor).toBe('#F7F3EA');
  });

  it('fills the entire field box in Certificate.tsx even for short names', () => {
    const d = designFromTemplate('classic', false, 'Box fill');
    const rec = makeField('recipient_name', 211, 250, templateById('classic')) as FieldItem;
    rec.style.bgColor = '#ABCDEF';
    d.items = [rec];

    const html = renderToStaticMarkup(
      createElement(Certificate, {
        design: d,
        values: { recipient_name: 'Li' },
        resolveSrc: () => '',
      }),
    );
    expect(html).toContain('background-color:#ABCDEF');
    expect(html).toContain('width:49.881%');
  });
});

describe('shared name detection and PDF fragment merging', () => {
  const A4_PAGE = { w: 842, h: 595 };

  it('merges baseline fragments of one name without merging distant columns', () => {
    const merged = mergeTextFragments([
      { text: 'A', x: 300, y: 240, w: 18, h: 36, fontSize: 32, baseline: 268 },
      { text: 'arav', x: 318, y: 240, w: 54, h: 36, fontSize: 32, baseline: 268 },
      { text: 'Sharma', x: 382, y: 240, w: 96, h: 36, fontSize: 32, baseline: 269 },
      { text: 'Signature', x: 110, y: 490, w: 70, h: 14, fontSize: 12, baseline: 500 },
      { text: 'Date', x: 640, y: 490, w: 40, h: 14, fontSize: 12, baseline: 500 },
    ]);

    const texts = merged.map((m) => m.text);
    expect(texts).toContain('Aarav Sharma');
    expect(texts).toContain('Signature');
    expect(texts).toContain('Date');
  });

  it('matches anchor-following line, placeholder text, and largest middle text', () => {
    const byAnchor = matchDetectedName(
      [
        { text: 'CERTIFICATE', x: 250, y: 80, w: 340, h: 42, fontSize: 36 },
        { text: 'This certificate is proudly presented to', x: 220, y: 200, w: 400, h: 16, fontSize: 14 },
        { text: 'Rohan Kulkarni', x: 280, y: 245, w: 280, h: 36, fontSize: 30 },
        { text: 'for active participation', x: 260, y: 315, w: 320, h: 16, fontSize: 14 },
      ],
      A4_PAGE,
    );
    expect(byAnchor?.text).toBe('Rohan Kulkarni');

    const byPlaceholder = matchDetectedName(
      [
        { text: 'Certificate', x: 300, y: 80, w: 240, h: 40, fontSize: 34 },
        { text: 'Jane Sample', x: 300, y: 260, w: 240, h: 34, fontSize: 30 },
      ],
      A4_PAGE,
    );
    expect(byPlaceholder?.text).toBe('Jane Sample');

    const byLargestMiddle = matchDetectedName(
      [
        { text: 'Certificate of Achievement', x: 200, y: 170, w: 440, h: 46, fontSize: 40 },
        { text: 'Priya Nair', x: 290, y: 260, w: 260, h: 36, fontSize: 32 },
        { text: 'Event Name', x: 320, y: 340, w: 200, h: 18, fontSize: 16 },
      ],
      A4_PAGE,
    );
    expect(byLargestMiddle?.text).toBe('Priya Nair');

    expect(matchDetectedName([], A4_PAGE)).toBeNull();
  });
});
