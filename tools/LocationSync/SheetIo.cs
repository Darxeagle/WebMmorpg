using System.Globalization;
using Google.Apis.Sheets.v4;
using Google.Apis.Sheets.v4.Data;

/// <summary>
/// Low-level Sheets API helpers shared by push/pull/diff — reading a full tab's rows, and (for push only)
/// clearing+rewriting a tab's entire data range in one call. Deliberately never writes a partial row range
/// (see LocationSync's README "why full-tab rewrite") — the recurring "off-by-one row" mistakes an agent
/// hand-editing cells kept making are structurally impossible if nothing ever computes which specific row
/// to touch.
/// </summary>
static class SheetIo
{
    // UNFORMATTEDVALUE, not the default FORMATTED_VALUE: the sheet's locale renders numbers with a comma
    // decimal separator (e.g. "0,15"), which breaks invariant-culture parsing — same reason GameDataSync's
    // own GetRows uses it (see tools/GameDataSync/Program.cs).
    public static IList<IList<object>> GetRows(SheetsService sheets, string spreadsheetId, string range)
    {
        var request = sheets.Spreadsheets.Values.Get(spreadsheetId, range);
        request.ValueRenderOption = SpreadsheetsResource.ValuesResource.GetRequest.ValueRenderOptionEnum.UNFORMATTEDVALUE;
        var response = request.Execute();
        return response.Values ?? new List<IList<object>>();
    }

    /// <summary>Same as <see cref="GetRows"/>, but a tab that doesn't exist yet (e.g. "Locations" before the first ever push) reads as empty rather than throwing — for read-only callers (diff/pull) that must never perform the tab-creation write <see cref="GetRows"/>'s caller normally does first.</summary>
    public static IList<IList<object>> GetRowsOrEmpty(SheetsService sheets, string spreadsheetId, string range)
    {
        try { return GetRows(sheets, spreadsheetId, range); }
        catch (Google.GoogleApiException e) when (e.HttpStatusCode == System.Net.HttpStatusCode.BadRequest) { return new List<IList<object>>(); }
    }

    /// <summary>
    /// Clears every existing data row in <paramref name="sheetName"/> (a generous fixed-size range, wide
    /// enough for any table this tool writes) then writes <paramref name="rows"/> starting at row 2 — a
    /// tab that shrinks (fewer rows than before) still ends up with no stale trailing rows, since the clear
    /// covers far more rows than any table here will ever have.
    /// </summary>
    public static void ReplaceRows(SheetsService sheets, string spreadsheetId, string sheetName, int columnCount, List<List<object>> rows)
    {
        var lastColumn = ColumnLetter(columnCount);
        sheets.Spreadsheets.Values.Clear(new ClearValuesRequest(), spreadsheetId, $"{sheetName}!A2:{lastColumn}20000").Execute();

        if (rows.Count == 0) return;

        var body = new ValueRange { Values = rows.Cast<IList<object>>().ToList() };
        var update = sheets.Spreadsheets.Values.Update(body, spreadsheetId, $"{sheetName}!A2");
        update.ValueInputOption = SpreadsheetsResource.ValuesResource.UpdateRequest.ValueInputOptionEnum.RAW;
        update.Execute();
    }

    /// <summary>1-based column index to a sheet column letter (27 -&gt; "AA") — every table here stays well under that, but no reason to hardcode a Z ceiling.</summary>
    public static string ColumnLetter(int columnCount)
    {
        var letters = "";
        var n = columnCount;
        while (n > 0)
        {
            var rem = (n - 1) % 26;
            letters = (char)('A' + rem) + letters;
            n = (n - 1) / 26;
        }
        return letters;
    }

    public static string Cell(IList<object> row, int index) => index < row.Count ? Convert.ToString(row[index], CultureInfo.InvariantCulture) ?? "" : "";

    public static int ParseIntOrDefault(string text) => string.IsNullOrWhiteSpace(text) ? 0 : int.Parse(text, CultureInfo.InvariantCulture);
    public static long ParseLongOrDefault(string text) => string.IsNullOrWhiteSpace(text) ? 0 : long.Parse(text, CultureInfo.InvariantCulture);
    public static double ParseDoubleOrDefault(string text) => string.IsNullOrWhiteSpace(text) ? 0 : double.Parse(text, CultureInfo.InvariantCulture);
    public static bool ParseBoolOrDefault(string text) => !string.IsNullOrWhiteSpace(text) && bool.Parse(text);

    /// <summary>Comma-separated ints (e.g. "13,14") into an array, or null if blank — mirrors GameDataSync's own ParseIntList for <see cref="QuestTemplate.ExtraRequiresQuestIds"/>.</summary>
    public static int[]? ParseIntList(string text) =>
        string.IsNullOrWhiteSpace(text) ? null : text.Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries).Select(s => int.Parse(s, CultureInfo.InvariantCulture)).ToArray();

    public static string IntListText(int[]? ids) => ids == null || ids.Length == 0 ? "" : string.Join(",", ids);
}
