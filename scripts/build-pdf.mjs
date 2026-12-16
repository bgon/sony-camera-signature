import {
    readFileSync,
    existsSync,
    createWriteStream,
    mkdirSync,
    copyFileSync,
} from "node:fs";
import { load } from "js-yaml";
import { marked } from "marked";
import { PDFDocument } from "pdfkit";
import { join } from "node:path";
const __dirname = import.meta.dirname;


// Convert 22mm to PDF points (1mm = 2.83465pt)
const MM_TO_PT = 2.83465;
const MARGIN = 22 * MM_TO_PT;

const COLORS = {
    text: '#111827',
    gray: '#6B7280',
    navyBlue: '#000080',
    inlineBorder: '#A9B3C1',
    inlineBg: '#fff3f3',
    rule: '#D1D5DB'
};

/**
 * Splits YAML frontmatter from the Markdown body.
 */
function parseDocument(rawMarkdown) {
    const match = rawMarkdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
    if (!match) return { meta: {}, content: rawMarkdown };
    return {
        meta: load(match[1]) || {},
        content: match[2]
    };
}

/**
 * Locates globally installed DejaVu TrueType fonts across Linux, macOS, and Windows.
 */
function findSystemFont(fileName) {
    const commonDirs = [
        // Linux (Ubuntu/Debian/Fedora/Arch)
        '/usr/share/fonts/truetype/dejavu',
        '/usr/share/fonts/TTF',
        '/usr/share/fonts/dejavu',
        '/usr/local/share/fonts',
        join(process.env.HOME || '', '.local/share/fonts'),
        // macOS (Homebrew / User / System)
        '/Library/Fonts',
        '/System/Library/Fonts/Supplemental',
        join(process.env.HOME || '', 'Library/Fonts'),
        // Windows
        'C:\\Windows\\Fonts'
    ];

    for (const dir of commonDirs) {
        const fullPath = join(dir, fileName);
        if (existsSync(fullPath)) return fullPath;
    }

    throw new Error(
        `Could not find ${fileName} in system font directories. Run "fc-list | grep -i DejaVu" to check its location.`
    );
}

/**
 * Strips inline Markdown syntax for clean plain-text PDF bookmarks and TOC entries.
 */
function cleanPlainText(text) {
    return text
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}

function generateSpecPdf(markdownPath, outputPath) {
    const raw = readFileSync(markdownPath, 'utf8');
    const { meta, content } = parseDocument(raw);
    const tokens = marked.lexer(content);

    // bufferPages: true is required to inject headers, footers, and TOC page numbers later
    const doc = new PDFDocument({
        size: 'A4',
        margins: { top: MARGIN + 15, bottom: MARGIN + 15, left: MARGIN, right: MARGIN },
        bufferPages: true,
        info: {
            Title: meta.title || 'Untitled Specification',
            Author: meta.author || '',
            Subject: meta.subtitle || ''
        }
    });

    const outputStream = createWriteStream(outputPath);
    doc.pipe(outputStream);

    // Register global DejaVu Fonts (matching mainfont & monofont)
    doc.registerFont('Main', findSystemFont('DejaVuSans.ttf'));
    doc.registerFont('Main-Bold', findSystemFont('DejaVuSans-Bold.ttf'));
    doc.registerFont('Main-Italic', findSystemFont('DejaVuSans-Oblique.ttf'));
    doc.registerFont('Mono', findSystemFont('DejaVuSansMono.ttf'));

    const pageWidth = doc.page.width - MARGIN * 2;
    const baseFontSize = 10; // fontsize: 10pt
    const lineGap = baseFontSize * 0.15; // linestretch: 1.15
    const tocDepth = meta['toc-depth'] || 3;

    // ==========================================
    // 1. TITLE PAGE / HEADER BLOCK
    // ==========================================
    doc.moveDown(2);
    doc.font('Main-Bold').fontSize(22).fillColor(COLORS.text)
        .text(meta.title || 'Untitled', { align: 'left' });

    if (meta.subtitle) {
        doc.moveDown(0.3);
        doc.font('Main').fontSize(14).fillColor(COLORS.gray)
            .text(meta.subtitle);
    }

    doc.moveDown(1);
    doc.font('Main').fontSize(10).fillColor(COLORS.text);
    if (meta.author) doc.text(`Author: ${meta.author}`);
    if (meta.date) doc.text(`Date: ${meta.date}`);
    if (meta.version) doc.text(`Version: ${meta.version}`);

    // ==========================================
    // 2. TABLE OF CONTENTS (Pre-calculate exact page count)
    // ==========================================
    const tocEntries = [];
    let tocStartPageIndex = null;
    let tocPageCount = 0;

    if (meta.toc) {
        const tocHeadings = tokens.filter(
            (t) => t.type === 'heading' && t.depth <= tocDepth
        );

        const rowHeight = 16; // Height per TOC line in points
        const firstPageUsableHeight = doc.page.height - (MARGIN + 55) - (MARGIN + 20);
        const nextPageUsableHeight = doc.page.height - (MARGIN + 20) - (MARGIN + 20);

        if (tocHeadings.length > 0) {
            const totalHeight = tocHeadings.length * rowHeight;
            if (totalHeight <= firstPageUsableHeight) {
                tocPageCount = 1;
            } else {
                const remainingHeight = totalHeight - firstPageUsableHeight;
                tocPageCount = 1 + Math.ceil(remainingHeight / nextPageUsableHeight);
            }
        } else {
            tocPageCount = 1;
        }

        // Reserve all required TOC pages upfront
        tocStartPageIndex = doc.bufferedPageRange().count; // Page index 1 (Page 2)
        for (let p = 0; p < tocPageCount; p++) {
            doc.addPage();
        }

        // Switch back to the FIRST TOC page (index 1) to draw the title
        doc.switchToPage(tocStartPageIndex);
        doc.font('Main-Bold').fontSize(16).fillColor('#000000')
            .text(meta['toc-title'] || 'Table of Contents');

        // Switch to the last reserved TOC page, then add a fresh page for body content
        doc.switchToPage(tocStartPageIndex + tocPageCount - 1);
        doc.addPage();
    }

    // Track nested native PDF sidebar bookmarks (root starts at doc.outline)
    const outlineStack = [{ depth: 0, item: doc.outline }];

    // ==========================================
    // 3. INLINE TOKEN RENDERER (Exact Word-Wrap Layout, No `continued: true`)
    // ==========================================
    function flattenInlineTokens(tokens, style = { bold: false, italic: false, link: null }) {
        const segments = [];
        if (!tokens) return segments;

        for (const t of tokens) {
            if (t.type === 'strong') {
                segments.push(...flattenInlineTokens(t.tokens, { ...style, bold: true }));
            } else if (t.type === 'em') {
                segments.push(...flattenInlineTokens(t.tokens, { ...style, italic: true }));
            } else if (t.type === 'link') {
                segments.push(...flattenInlineTokens(t.tokens, { ...style, link: t.href }));
            } else if (t.type === 'codespan') {
                segments.push({ type: 'code', text: t.text, ...style });
            } else {
                const raw = t.text || t.raw || '';
                // Split into words and whitespace so each word wraps cleanly
                const parts = raw.split(/(\s+)/);
                for (const part of parts) {
                    if (part.length > 0) {
                        segments.push({ type: 'text', text: part, ...style });
                    }
                }
            }
        }
        return segments;
    }

    function renderInlineTokens(inlineTokens, startX = MARGIN) {
        const segments = flattenInlineTokens(inlineTokens);
        const maxX = doc.page.width - MARGIN;
        const lineHeight = baseFontSize * 1.35; // Clean line spacing
        let curX = startX;
        let curY = doc.y;

        for (const seg of segments) {
            if (seg.type === 'code') {
                doc.font('Mono').fontSize(baseFontSize - 1);
                const padX = 3;
                const padY = 1.5;
                const boxW = doc.widthOfString(seg.text) + padX * 2;
                const boxH = doc.currentLineHeight() + padY * 2;

                // Wrap to next line if box doesn't fit
                if (curX + boxW > maxX && curX > startX) {
                    curX = startX;
                    curY += lineHeight;
                }

                // Page break check
                if (curY + lineHeight > doc.page.height - MARGIN - 15) {
                    doc.addPage();
                    curY = doc.y;
                    curX = startX;
                }

                // 1. Draw box at exact (curX, curY)
                doc.save()
                    .rect(curX, curY - padY, boxW, boxH)
                    .fillAndStroke(COLORS.inlineBg, COLORS.inlineBorder)
                    .restore();

                // 2. Draw monospace text centered inside box
                doc.fillColor(COLORS.text)
                    .text(seg.text, curX + padX, curY, { lineBreak: false });

                curX += boxW + 1;
            } else {
                // Ignore leading spaces at the start of a wrapped line
                if (curX === startX && /^\s+$/.test(seg.text)) continue;

                const fontName = seg.bold ? 'Main-Bold' : seg.italic ? 'Main-Italic' : 'Main';
                const color = seg.link ? COLORS.navyBlue : COLORS.text;
                doc.font(fontName).fontSize(baseFontSize).fillColor(color);

                const wordW = doc.widthOfString(seg.text);

                // Wrap to next line if word overflows right margin
                if (curX + wordW > maxX && curX > startX && !/^\s+$/.test(seg.text)) {
                    curX = startX;
                    curY += lineHeight;
                }

                // Page break check
                if (curY + lineHeight > doc.page.height - MARGIN - 15) {
                    doc.addPage();
                    curY = doc.y;
                    curX = startX;
                }

                doc.text(seg.text, curX, curY, {
                    lineBreak: false,
                    link: seg.link || undefined,
                    underline: Boolean(seg.link)
                });

                curX += wordW;
            }
        }

        // Advance PDFKit's Y cursor below the last rendered line
        doc.x = MARGIN;
        doc.y = curY + lineHeight;
    }

    // ==========================================
    // 4. BLOCK TOKEN RENDERER (Headings, Tables, Code)
    // ==========================================
    for (const token of tokens) {
        switch (token.type) {
            case 'heading': {
                const sizes = { 1: 16, 2: 13, 3: 11, 4: 10 };
                const size = sizes[token.depth] || 10;

                doc.moveDown(0.8);
                const currentPage = doc.bufferedPageRange().count;
                const cleanTitle = cleanPlainText(token.text);

                // 1. Named destination for clickable TOC page links
                const destId = `heading-${tocEntries.length}`;
                doc.addNamedDestination(destId);

                // 2. Native PDF sidebar outline (Bookmarks panel)
                if (token.depth <= tocDepth) {
                    while (
                        outlineStack.length > 1 &&
                        outlineStack[outlineStack.length - 1].depth >= token.depth
                    ) {
                        outlineStack.pop();
                    }

                    const parentOutline = outlineStack[outlineStack.length - 1].item;
                    const newOutlineItem = parentOutline.addItem(cleanTitle);
                    outlineStack.push({ depth: token.depth, item: newOutlineItem });
                }

                // 3. Record entry for the visual Table of Contents page
                if (meta.toc && token.depth <= tocDepth) {
                    tocEntries.push({
                        depth: token.depth,
                        text: cleanTitle,
                        page: currentPage,
                        dest: destId
                    });
                }

                doc.font('Main-Bold').fontSize(size).fillColor(COLORS.text)
                    .text(cleanTitle, { lineGap });
                doc.fontSize(baseFontSize).moveDown(0.3);
                break;
            }

            case 'paragraph': {
                doc.fontSize(baseFontSize);
                renderInlineTokens(token.tokens);
                doc.moveDown(0.6);
                break;
            }

            case 'code': {
                const pad = 8;
                doc.font('Mono').fontSize(9);
                const codeHeight = doc.heightOfString(token.text, { width: pageWidth - pad * 2 });

                if (doc.y + codeHeight + pad * 2 > doc.page.height - MARGIN - 20) {
                    doc.addPage();
                }

                doc.save()
                    .rect(MARGIN, doc.y, pageWidth, codeHeight + pad * 2)
                    .fillAndStroke(COLORS.inlineBg, COLORS.inlineBorder)
                    .restore();

                doc.fillColor(COLORS.text)
                    .text(token.text, MARGIN + pad, doc.y + pad, { width: pageWidth - pad * 2 });

                doc.x = MARGIN;
                doc.fontSize(baseFontSize).moveDown(0.8);
                break;
            }

            case 'list': {
                for (let i = 0; i < token.items.length; i++) {
                    const item = token.items[i];
                    const prefix = token.ordered ? `${i + 1}.` : '•';

                    // Check page break before starting a new list item
                    if (doc.y + baseFontSize * 1.35 > doc.page.height - MARGIN - 15) {
                        doc.addPage();
                    }

                    const itemStartY = doc.y;

                    // 1. Draw bullet / number at left indent (MARGIN + 10)
                    doc.font('Main').fontSize(baseFontSize).fillColor(COLORS.text)
                        .text(prefix, MARGIN + 10, itemStartY, {
                            width: 14,
                            lineBreak: false
                        });

                    // 2. Restore exact Y and render item text starting 14pt to the right (MARGIN + 24)
                    doc.y = itemStartY;
                    const inlineTokens = item.tokens?.[0]?.tokens || [{ type: 'text', text: item.text }];
                    renderInlineTokens(inlineTokens, MARGIN + 24);

                    doc.moveDown(0.2);
                }
                doc.moveDown(0.4);
                break;
            }

            case 'table': {
                const colCount = token.header.length;
                const colWidth = pageWidth / colCount;
                const cellPadX = 5;
                const cellPadY = 5;
                const borderColor = '#9CA3AF'; // Clean slate gray grid lines
                const pageBottom = doc.page.height - MARGIN - 20;

                doc.moveDown(0.5);
                let y = doc.y;
                let segmentTopY = y; // Tracks top of table on the current page for vertical lines

                // Helper to draw vertical column dividers for the current page segment
                const drawVerticalLines = (topY, bottomY) => {
                    doc.save().lineWidth(0.5).strokeColor(borderColor);
                    for (let c = 0; c <= colCount; c++) {
                        const lineX = MARGIN + c * colWidth;
                        doc.moveTo(lineX, topY).lineTo(lineX, bottomY).stroke();
                    }
                    doc.restore();
                };

                // Helper to draw a horizontal row rule
                const drawHorizontalLine = (lineY, width = 0.5, color = borderColor) => {
                    doc.save()
                        .moveTo(MARGIN, lineY)
                        .lineTo(MARGIN + pageWidth, lineY)
                        .lineWidth(width)
                        .strokeColor(color)
                        .stroke()
                        .restore();
                };

                const measureRowHeight = (row, fontName) => {
                    doc.font(fontName).fontSize(9.5);
                    let maxHeight = 0;
                    row.forEach((cell) => {
                        const h = doc.heightOfString(cleanPlainText(cell.text), {
                            width: colWidth - cellPadX * 2
                        });
                        if (h > maxHeight) maxHeight = h;
                    });
                    return maxHeight;
                };

                const headerMaxH = measureRowHeight(token.header, 'Main-Bold');
                const headerTotalHeight = headerMaxH + cellPadY * 2;
                const firstRowHeight = token.rows.length > 0
                    ? measureRowHeight(token.rows[0], 'Main') + cellPadY * 2
                    : 0;

                // Do not start a table near the bottom edge: PDFKit would add a
                // page for every explicit-coordinate header cell call.
                if (y + headerTotalHeight + firstRowHeight > pageBottom) {
                    doc.addPage();
                    y = MARGIN + 15;
                    segmentTopY = y;
                }

                const drawHeaderRow = (topY, topRuleWidth = 1.0, topRuleColor = '#111827') => {
                    drawHorizontalLine(topY, topRuleWidth, topRuleColor);
                    doc.font('Main-Bold').fontSize(9.5).fillColor(COLORS.text);
                    token.header.forEach((cell, i) => {
                        doc.text(
                            cleanPlainText(cell.text),
                            MARGIN + i * colWidth + cellPadX,
                            topY + cellPadY,
                            { width: colWidth - cellPadX * 2 }
                        );
                    });
                    const nextY = topY + headerTotalHeight;
                    drawHorizontalLine(nextY, 1.0, '#111827');
                    return nextY;
                };

                // 1. Top border + header row
                y = drawHeaderRow(y);

                // 2. Data Rows
                doc.font('Main').fontSize(9.5).fillColor(COLORS.text);
                for (const row of token.rows) {
                    const maxRowHeight = measureRowHeight(row, 'Main');
                    const rowTotalHeight = maxRowHeight + cellPadY * 2;

                    // If row won't fit on current page, close vertical lines,
                    // break page, and repeat the header on the new grid.
                    if (y + rowTotalHeight > pageBottom) {
                        drawVerticalLines(segmentTopY, y);
                        doc.addPage();
                        y = MARGIN + 15;
                        segmentTopY = y;
                        y = drawHeaderRow(y, 0.5, borderColor);
                        doc.font('Main').fontSize(9.5).fillColor(COLORS.text);
                    }

                    // Render cell text
                    row.forEach((cell, i) => {
                        doc.text(
                            cleanPlainText(cell.text),
                            MARGIN + i * colWidth + cellPadX,
                            y + cellPadY,
                            { width: colWidth - cellPadX * 2 }
                        );
                    });

                    y += rowTotalHeight;
                    // Bottom border for each row
                    drawHorizontalLine(y, 0.5, borderColor);
                }

                // 3. Draw all vertical column borders from top to bottom of the final segment
                drawVerticalLines(segmentTopY, y);

                doc.x = MARGIN;
                doc.y = y + 10;
                doc.fontSize(baseFontSize);
                break;
            }


            case 'hr': {
                doc.moveDown(0.5);
                doc.moveTo(MARGIN, doc.y).lineTo(MARGIN + pageWidth, doc.y)
                    .lineWidth(0.5).strokeColor(COLORS.rule).stroke();
                doc.moveDown(0.8);
                break;
            }
        }
    }

    // ==========================================
    // 5. POPULATE MULTI-PAGE TABLE OF CONTENTS
    // ==========================================
    if (meta.toc && tocStartPageIndex !== null) {
        let currentTocPage = tocStartPageIndex;
        doc.switchToPage(currentTocPage);
        doc.y = MARGIN + 55;

        for (const entry of tocEntries) {
            // If current TOC page is full, switch to the next pre-reserved TOC page
            if (doc.y + 16 > doc.page.height - MARGIN - 20) {
                currentTocPage++;
                doc.switchToPage(currentTocPage);
                doc.y = MARGIN + 20;
            }

            const indent = (entry.depth - 1) * 15;
            const font = entry.depth === 1 ? 'Main-Bold' : 'Main';

            doc.font(font).fontSize(10).fillColor('#000000');
            const y = doc.y;

            // Clickable section title
            doc.text(entry.text, MARGIN + indent, y, {
                goTo: entry.dest,
                width: pageWidth - indent - 30,
                lineBreak: false
            });

            // Clickable right-aligned page number
            doc.text(String(entry.page), MARGIN, y, {
                align: 'right',
                width: pageWidth,
                goTo: entry.dest,
                lineBreak: false
            });

            doc.y = y + 16;
        }
    }

    // ==========================================
    // 6. APPLY FANCYHDR HEADERS & FOOTERS TO ALL PAGES
    // ==========================================
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
        // Skip fancyhdr on Title Page (page 0) to match standard LaTeX article behavior
        if (i === 0) continue;

        doc.switchToPage(i);

        // Temporarily clear margins so drawing in the header/footer zone never triggers auto page-breaks
        const origTop = doc.page.margins.top;
        const origBottom = doc.page.margins.bottom;
        doc.page.margins.top = 0;
        doc.page.margins.bottom = 0;

        doc.font('Main').fontSize(8.5).fillColor(COLORS.gray);

        // Header Y position & \headrulewidth{0.4pt}
        const headerY = MARGIN - 12;
        doc.text(meta.title || '', MARGIN, headerY, {
            align: 'left',
            width: pageWidth,
            lineBreak: false
        });
        doc.text(`v${meta.version || ''}`, MARGIN, headerY, {
            align: 'right',
            width: pageWidth,
            lineBreak: false
        });
        doc.moveTo(MARGIN, headerY + 12).lineTo(MARGIN + pageWidth, headerY + 12)
            .lineWidth(0.4).strokeColor(COLORS.gray).stroke();

        // Footer Y position & \footrulewidth{0.4pt}
        const footerY = doc.page.height - MARGIN + 8;
        doc.moveTo(MARGIN, footerY - 4).lineTo(MARGIN + pageWidth, footerY - 4)
            .lineWidth(0.4).strokeColor(COLORS.gray).stroke();
        doc.text(
            'This document is not published, endorsed, or supported by Sony',
            MARGIN,
            footerY,
            {
                align: 'left',
                width: pageWidth - 40,
                lineBreak: false
            }
        );
        doc.text(String(i + 1), MARGIN, footerY, {
            align: 'right',
            width: pageWidth,
            lineBreak: false
        });

        // Restore original margins
        doc.page.margins.top = origTop;
        doc.page.margins.bottom = origBottom;
    }

    doc.end();
    outputStream.on("finish", () => {
        const publicDir = join(__dirname, '..', 'public');
        const publicOutputPath = join(publicDir, 'Sony Authenticity Signature 1.0 - specifications.pdf');
        mkdirSync(publicDir, { recursive: true });
        copyFileSync(outputPath, publicOutputPath);
        console.log(`Generated PDF successfully: ${outputPath}`);
        console.log(`Copied PDF for web download: ${publicOutputPath}`);
    });
}

const markdownPath = join(__dirname, '..', 'specifications.md');
const outputPath = join(__dirname, '..', 'Sony Authenticity Signature 1.0 - specifications.pdf');

generateSpecPdf(markdownPath, outputPath);