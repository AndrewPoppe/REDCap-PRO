<?php

namespace YaleREDCap\REDCapPRO;

/**
 * Splits the text of an uploaded CSV file into rows of cells
 */
class CsvParser
{
    /**
     * Parses CSV text the way spreadsheet programs write it: a UTF-8 byte order mark at the start
     * (Excel's "CSV UTF-8") is ignored, lines may end in LF, CRLF or CR, and a quoted value may
     * contain commas, doubled quotes and line breaks.
     *
     * @param string $csvString
     *
     * @return array<int, array<int, string>> One array of cells per line; a blank line is [ '' ]
     */
    public static function parse(string $csvString) : array
    {
        $csvString = preg_replace('/^\xEF\xBB\xBF/', '', $csvString);
        $csvString = str_replace([ "\r\n", "\r" ], "\n", $csvString);

        $stream = fopen('php://temp', 'r+');
        fwrite($stream, $csvString);
        rewind($stream);
        $rows = [];
        while ( ($row = fgetcsv($stream, 0, ',', '"', '\\')) !== false ) {
            // fgetcsv() returns [ null ] for a blank line
            $rows[] = array_map(fn($cell) => $cell ?? '', $row);
        }
        fclose($stream);

        return $rows === [] ? [ [ '' ] ] : $rows;
    }
}
