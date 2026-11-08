# -*- coding: utf-8 -*-
"""Build the vehicle owner's sections of Appendix J with device versions.

Every screen a vehicle owner uses (signing in through the portal) is pictured
on a desktop monitor, a laptop and a cellphone, with the manual's numbered
callouts on each, then one callout table under the three. The pictures come
from capture/shots/device-frames.mjs; the wording comes from images/README.md,
the same generated source as the main manual, so the two never disagree.

    backend/venv/Scripts/python.exe docs/user-manual/build_device_docx.py \
        --template "<Appendix J .docx whose styles to use>" --out "<new .docx>"

The template is the manuscript's own Appendix J (Letter, 1.5" left margin,
Bookman Old Style): only its styles, numbering and page setup are used, and
its body and pictures are dropped. Pages stay portrait throughout, because the
manuscript is imported into Google Docs, which drops pictures that sit in a
landscape section.
"""

import argparse
import copy
import io
import json
import os
import re

from PIL import Image
from docx import Document
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Inches

HERE = os.path.dirname(os.path.abspath(__file__))
IMAGES = os.path.join(HERE, 'images')
DEVICES = os.path.join(IMAGES, 'device-versions')
README = os.path.join(IMAGES, 'README.md')

# Figure id -> manual number, in the order the owner meets the screens.
FIGURES = [
    ('01-getting-started', '01-login-page', '1.01'),
    ('01-getting-started', '02-two-factor-code', '1.02'),
    ('01-getting-started', '03-forgot-password', '1.03'),
    ('01-getting-started', '04-privacy-consent', '1.04'),
    ('01-getting-started', '05-application-form', '1.05'),
    ('01-getting-started', '05b-student-application-form', '1.06'),
    ('01-getting-started', '05c-payment', '1.07'),
    ('04-vehicle-owner', '01-portal-overview', '4.01'),
    ('04-vehicle-owner', '02-portal-violations-parking', '4.02'),
    ('04-vehicle-owner', '03-security-two-factor', '4.03'),
]
CHAPTERS = {
    '01-getting-started': ('1. Getting Started', 'Signing in, password reset, applying for a vehicle pass, and guard sign-in at a gate.'),
    '04-vehicle-owner': ('4. Vehicle Owner', 'The portal registered vehicle owners see.'),
}

# Prose the manuscript carries that the generated README does not.
EXTRA_NOTES = {
    '1.06': ['After the form is submitted, the applicant pays the Vehicle Pass fee at the Accounting Office and '
             'records it on the payment page: the Official Receipt number and a photograph of the receipt, which '
             'is required. The photograph backs up the number, which on its own is only a claim. It is never '
             'emailed, and it is never shown outside the CDSO review screen.'],
}

READING_NOTE = (
    'Every screen a vehicle owner uses is pictured on three devices: a desktop monitor (1920 × 1080), '
    'a laptop (1366 × 768) and a cellphone (390 × 844). The layout rearranges itself to fit each screen, '
    'and the numbered boxes mark the same parts on all three, so the one table under the pictures explains '
    'every version. Where a page is longer than the screen, it is shown again after scrolling, as Screen 1, '
    'Screen 2 and so on.'
)

TEXT_TWIPS = 8640                      # 6.0" between the 1.5" and 1" margins
NUM_TWIPS, DESC_TWIPS = 864, 7776
PRINT_IN = {'monitor': 5.6, 'laptop': 5.6, 'phone': {1: 2.5, 2: 5.0, 3: 5.8}}
DPI, QUALITY = 350, 85
DEVICE_WORD = {'monitor': 'monitor', 'laptop': 'laptop', 'phone': 'cellphone'}


# ── README ────────────────────────────────────────────────────────────────
def parse_readme():
    """Title, intro, callouts and notes of each figure, keyed by image path."""
    text = open(README, encoding='utf-8').read()
    out = {}
    for block in re.split(r'\n### ', text)[1:]:
        lines = block.split('\n')
        title = lines[0].strip()
        m = re.search(r'!\[[^\]]*\]\(([^)]+)\)', block)
        if not m:
            continue
        body = block[m.end():].strip('\n')
        body = body.split('\n## ')[0]
        paras, callouts, notes = [], [], []
        quote = []
        for raw in body.split('\n'):
            line = raw.rstrip()
            if line.startswith('>'):
                quote.append(line[1:].strip())
                continue
            if quote:
                notes.append(' '.join(quote)); quote = []
            cm = re.match(r'^(\d+)\. \*\*(.+?)\*\*: (.*)$', line)
            if cm:
                callouts.append((int(cm.group(1)), cm.group(2), cm.group(3)))
            elif line.strip():
                paras.append(line.strip())
        if quote:
            notes.append(' '.join(quote))
        out[m.group(1)] = {'title': title, 'intro': paras[0] if paras else '', 'callouts': callouts, 'notes': notes}
    return out


# ── XML helpers ───────────────────────────────────────────────────────────
def esc(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def runs_xml(text, base_rpr=''):
    """**bold** spans become bold runs."""
    out = []
    for i, part in enumerate(re.split(r'\*\*', text)):
        if not part:
            continue
        rpr = base_rpr + ('<w:b/>' if i % 2 else '')
        out.append(f'<w:r>{f"<w:rPr>{rpr}</w:rPr>" if rpr else ""}<w:t xml:space="preserve">{esc(part)}</w:t></w:r>')
    return ''.join(out)


def para(ppr, inner):
    return parse_xml(f'<w:p {nsdecls("w")}><w:pPr>{ppr}</w:pPr>{inner}</w:p>')


class Builder:
    def __init__(self, template):
        self.doc = Document(template)
        body = self.doc.element.body
        self.sect = body.find(qn('w:sectPr'))
        for child in list(body):
            if child is not self.sect:
                body.remove(child)
        # Drop the template's pictures so only this build's are carried.
        part = self.doc.part
        for rid, rel in list(part.rels.items()):
            if rel.reltype.endswith('/image'):
                part.drop_rel(rid)
        self.body = body
        self.bookmark = 100
        self.figures = []          # (group, number, title, bookmark)

    def add(self, el):
        self.sect.addprevious(el)

    def heading(self, style, text):
        self.add(para(f'<w:pStyle w:val="{style}"/>', runs_xml(text)))

    def body_para(self, text, keep=False, after=None):
        ppr = ('<w:keepNext/>' if keep else '') + \
            f'<w:spacing{f" w:after=\"{after}\"" if after is not None else ""} w:line="480" w:lineRule="auto"/>'
        self.add(para(ppr, runs_xml(text)))

    def note(self, text):
        self.add(para('<w:spacing w:after="120" w:line="480" w:lineRule="auto"/><w:ind w:firstLine="720"/>', runs_xml(text)))

    def bold_line(self, text, keep=True):
        self.add(para(('<w:keepNext/>' if keep else '') + '<w:spacing w:before="120"/>', runs_xml(f'**{text}**')))

    def bullet(self, text):
        self.add(para('<w:pStyle w:val="ListBullet"/><w:spacing w:line="480" w:lineRule="auto"/>', runs_xml(text)))

    def page_break(self):
        self.add(para('', '<w:r><w:br w:type="page"/></w:r>'))

    def picture(self, png, width_in):
        im = Image.open(png).convert('RGB')
        px = int(width_in * DPI)
        if im.width > px:
            im = im.resize((px, round(im.height * px / im.width)), Image.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, 'JPEG', quality=QUALITY, optimize=True)
        buf.seek(0)
        p = self.doc.add_paragraph()           # appended before sectPr by python-docx
        p.paragraph_format.keep_with_next = True
        pPr = p._p.get_or_add_pPr()
        pPr.append(parse_xml(f'<w:spacing {nsdecls("w")} w:before="80" w:after="80"/>'))
        pPr.append(parse_xml(f'<w:jc {nsdecls("w")} w:val="center"/>'))
        p.add_run().add_picture(buf, width=Inches(width_in))

    def caption(self, number, title, group):
        self.bookmark += 1
        name = '_Fig' + number.replace('.', '_')
        self.figures.append((group, number, title, name))
        self.add(para('<w:spacing w:after="240"/><w:jc w:val="center"/>',
                      f'<w:bookmarkStart w:id="{self.bookmark}" w:name="{name}"/>'
                      f'<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Figure {number}. </w:t></w:r>'
                      f'<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">{esc(title)}</w:t></w:r>'
                      f'<w:bookmarkEnd w:id="{self.bookmark}"/>'))

    def callout_table(self, callouts):
        border = ''.join(f'<w:{s} w:val="single" w:sz="6" w:space="0" w:color="7F7F7F"/>' for s in ('top', 'left', 'bottom', 'right'))
        rows = []
        for n, label, desc in callouts:
            rows.append(
                '<w:tr><w:trPr><w:cantSplit/><w:jc w:val="center"/></w:trPr>'
                f'<w:tc><w:tcPr><w:tcW w:w="{NUM_TWIPS}" w:type="dxa"/><w:tcBorders>{border}</w:tcBorders></w:tcPr>'
                f'<w:p><w:pPr><w:spacing w:before="40" w:after="40"/><w:jc w:val="center"/></w:pPr>{runs_xml(f"**{n}**")}</w:p></w:tc>'
                f'<w:tc><w:tcPr><w:tcW w:w="{DESC_TWIPS}" w:type="dxa"/><w:tcBorders>{border}</w:tcBorders></w:tcPr>'
                f'<w:p><w:pPr><w:keepNext/><w:spacing w:before="40"/></w:pPr>{runs_xml(f"**{label}**")}</w:p>'
                f'<w:p><w:pPr><w:spacing w:after="60"/><w:jc w:val="both"/></w:pPr>{runs_xml(desc)}</w:p></w:tc></w:tr>')
        self.add(parse_xml(
            f'<w:tbl {nsdecls("w")}><w:tblPr><w:tblW w:w="{TEXT_TWIPS}" w:type="dxa"/><w:jc w:val="center"/>'
            '<w:tblLayout w:type="fixed"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" '
            'w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>'
            f'<w:tblGrid><w:gridCol w:w="{NUM_TWIPS}"/><w:gridCol w:w="{DESC_TWIPS}"/></w:tblGrid>'
            + ''.join(rows) + '</w:tbl>'))
        self.add(para('<w:spacing w:after="120"/>', ''))

    def list_of_figures(self, anchor):
        """The LoF rows for these sections, in the manuscript's own layout."""
        tabs = '<w:tabs><w:tab w:val="left" w:pos="1224"/><w:tab w:val="right" w:leader="dot" w:pos="8640"/></w:tabs>'
        els = [para('<w:pageBreakBefore/><w:spacing w:after="240"/><w:jc w:val="center"/>', runs_xml('**USER MANUAL LIST OF FIGURES (VEHICLE OWNER SCREENS)**')),
               para('<w:tabs><w:tab w:val="left" w:pos="1224"/><w:tab w:val="right" w:pos="8640"/></w:tabs><w:spacing w:line="360" w:lineRule="auto"/>',
                    runs_xml('**Figure**') + '<w:r><w:rPr><w:b/></w:rPr><w:tab/><w:t>Title</w:t></w:r>'
                    '<w:r><w:rPr><w:b/></w:rPr><w:tab/><w:t>Page</w:t></w:r>')]
        group_names = {'01-getting-started': 'Getting Started', '04-vehicle-owner': 'Vehicle Owner'}
        last = None
        for group, number, title, name in self.figures:
            if group != last:
                els.append(para('<w:keepNext/><w:spacing w:before="120" w:line="360" w:lineRule="auto"/>', runs_xml(f'**{group_names[group]}**')))
                last = group
            # Hanging indent: a title that wraps continues under the title,
            # and its page number stays on the dot leader of the last line.
            els.append(para(f'{tabs}<w:spacing w:line="360" w:lineRule="auto"/><w:ind w:left="1224" w:right="640" w:hanging="1224"/>',
                            f'<w:r><w:t>{esc(number)}</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve">{esc(title)}</w:t></w:r><w:r><w:tab/></w:r>'
                            '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
                            f'<w:r><w:instrText xml:space="preserve"> PAGEREF {name} \\h </w:instrText></w:r>'
                            '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:noProof/></w:rPr><w:t>0</w:t></w:r>'
                            '<w:r><w:fldChar w:fldCharType="end"/></w:r>'))
        els.append(para('', '<w:r><w:br w:type="page"/></w:r>'))
        for el in els:
            anchor.addprevious(el)


def pictures_for(group, file):
    """Every device picture of a figure, in reading order, with its caption tail."""
    info = json.load(open(os.path.join(DEVICES, group, f'{file}--devices.json'), encoding='utf-8'))
    out = []
    for key in ('monitor', 'laptop', 'phone'):
        dev = info['devices'].get(key)
        if not dev:
            continue
        word = DEVICE_WORD[key]
        if key != 'phone':
            for pic in dev['pictures']:
                tail = f' on a {word}' + (f' (screen {pic["screen"]} of {pic["of"]})' if pic['of'] > 1 else '')
                out.append((os.path.join(DEVICES, pic['out']), PRINT_IN[key], tail))
        else:
            first = 1
            for pic in dev['pictures']:
                n = pic['phones']
                last = first + n - 1
                if dev['screens'] == 1:
                    tail = f' on a {word}'
                elif n == 1:
                    tail = f' on a {word} (screen {first} of {dev["screens"]})'
                else:
                    span = f'{first} and {last}' if n == 2 else f'{first} to {last}'
                    whole = n == dev['screens']
                    tail = f' on a {word} (screens {span}' + ('' if whole else f' of {dev["screens"]}') + ')'
                out.append((os.path.join(DEVICES, pic['out']), PRINT_IN['phone'][n], tail))
                first = last + 1
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--template', required=True)
    ap.add_argument('--out', required=True)
    args = ap.parse_args()

    texts = parse_readme()
    b = Builder(args.template)

    b.bold_line('How to read the pictures:')
    b.bullet(READING_NOTE)
    lof_anchor = parse_xml(f'<w:p {nsdecls("w")}/>')
    b.add(lof_anchor)

    chapter = None
    for group, file, number in FIGURES:
        t = texts[f'{group}/{file}.png']
        if group != chapter:
            if chapter is not None:
                b.page_break()
            chapter = group
            b.heading('Heading1', CHAPTERS[group][0])
            b.body_para(CHAPTERS[group][1])
        b.heading('Heading2', f'{number} {t["title"]}')
        b.body_para(t['intro'], keep=True, after=160)
        for i, (png, width, tail) in enumerate(pictures_for(group, file)):
            b.picture(png, width)
            b.caption(f'{number}{chr(ord("a") + i)}', t['title'] + tail, group)
        b.callout_table(t['callouts'])
        for note in EXTRA_NOTES.get(number, []) + t['notes']:
            b.note(note)

    b.list_of_figures(lof_anchor)
    lof_anchor.getparent().remove(lof_anchor)
    b.doc.save(args.out)
    print('wrote', args.out, f'({len(b.figures)} figures)')


if __name__ == '__main__':
    main()
