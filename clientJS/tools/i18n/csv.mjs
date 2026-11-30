// CSV reader and writer for the string table (locales/ui.csv). Plain RFC 4180 plus what Google Sheets and Excel produce:
// a UTF-8 BOM, CRLF / LF / lone CR line ends, quoted cells with "" for a quote, commas and line breaks inside quoted cells,
// an empty last line. No dependencies (the client has none to spare).

/** Parses CSV text into rows of cells (strings). A blank line is skipped. Throws on an unterminated quote. */
export function parseCsv(text) {
    let src = String(text);
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;
    let cellQuoted = false; // the current cell opened with a quote (an empty quoted cell "" is still a cell)
    let rowQuoted = false; // some cell of the current row was quoted (so a row of one empty quoted cell is not a blank line)
    let i = 0;
    const n = src.length;

    const endCell = () => { row.push(cell); cell = ''; cellQuoted = false; };
    const endRow = () => {
        endCell();
        if (!(row.length === 1 && row[0] === '' && !rowQuoted)) rows.push(row);
        row = [];
        rowQuoted = false;
    };

    while (i < n) {
        const c = src[i];
        if (inQuotes) {
            if (c === '"') {
                if (src[i + 1] === '"') { cell += '"'; i += 2; continue; }
                inQuotes = false;
            } else {
                cell += c;
            }
            i++;
            continue;
        }
        if (c === '"' && cell === '' && !cellQuoted) { inQuotes = true; cellQuoted = true; rowQuoted = true; i++; continue; }
        if (c === ',') { endCell(); i++; continue; }
        if (c === '\r') { endRow(); i += src[i + 1] === '\n' ? 2 : 1; continue; }
        if (c === '\n') { endRow(); i++; continue; }
        cell += c;
        i++;
    }
    if (inQuotes) throw new Error('CSV: a quoted cell is never closed');
    if (cell !== '' || row.length > 0 || cellQuoted) endRow();
    return rows;
}

function quoteCell(value) {
    const s = String(value ?? '');
    return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rows of cells to CSV text (LF line ends, a cell is quoted only when it needs it, final newline). */
export function writeCsv(rows) {
    return rows.map((r) => r.map(quoteCell).join(',')).join('\n') + '\n';
}
