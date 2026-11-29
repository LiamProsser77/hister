---
date: '2026-07-09T00:00:00+00:00'
draft: false
title: 'File Types'
description: 'Review supported local files, directory filters, document formats, and archive import behavior.'
---

Nogon can index local files from configured directories and from explicit imports. Directory indexing is controlled by the `indexer.directories` configuration. After you configure a directory, restart the Nogon server. It automatically scans the directory at startup and watches it for later changes. You do not need to run `nogon import file` for this automatic tracking.

## Local File Indexing

| File type  | Extensions                     | Indexed content                               | Title source                                                    |
| ---------- | ------------------------------ | --------------------------------------------- | --------------------------------------------------------------- |
| PDF        | `.pdf`                         | Extracted plain text from all readable pages. | File path fallback                                              |
| DOCX       | `.docx`                        | Paragraph text.                               | DOCX metadata title when present, otherwise file path fallback  |
| Markdown   | `.md`, `.markdown`             | Rendered Markdown text.                       | First H1 heading when present, otherwise file path fallback     |
| Org mode   | `.org`                         | Rendered Org text.                            | Org `TITLE` value when present, otherwise file path fallback    |
| HTML       | `.html`, `.htm`                | Extracted page text.                          | Extracted page title when present, otherwise file path fallback |
| Plain text | Any file with valid UTF 8 text | Full file contents.                           | File path fallback                                              |

Files that do not match a specialized handler are treated as plain text. Binary files are skipped.

Org files that read other files through `#+INCLUDE` or `#+SETUPFILE` are rejected. Include the needed content directly in the Org file before indexing it.

For directories watched by the server, symbolic links are indexed only when their targets remain inside the configured directory. The configured directory itself may be a symbolic link. Run `nogon reindex` after upgrading to remove previously indexed files reached through links outside those directories.

PDF previews preserve extracted line breaks, indentation, and paragraph spacing. Pages appear separately when page boundaries are available. Previews show saved text, so original images, fonts, and column layouts are not reproduced. Older PDFs gain the improved text layout immediately; import or submit them again to recover page boundaries, or use `nogon reindex` for watched local PDFs.

DOCX previews preserve paragraphs, standard headings, and directly applied bold, italic, and underline formatting. Images, tables, list numbering, and original page layouts are not reproduced. Older DOCX files gain paragraph spacing immediately; import them again to recover formatting, or use `nogon reindex` for watched local files.

Plain text previews preserve line breaks, blank lines, and indentation. By default, long lines wrap to fit the preview panel.

Change **Highlight code**, **Wrap lines**, or **Show line numbers** in a code preview or under **Previews** in **My preferences**. Guests save these choices in their browser. If you sign in to a personal account, the choices follow you across browsers. The code language you select stays in this browser for that document.

Large files and very long lines open as plain text and still support line wrapping. Highlighting and line numbers resume on smaller files according to your preferences. **Copy code** always preserves the original whitespace and excludes the displayed line numbers.

Watched HTML files use the same extractor chain as browser submissions, including Readability and structured metadata extraction, before language detection. Their original HTML is kept for previews, and their file identity is preserved even when the page contains a canonical URL. Run `nogon reindex` after upgrading to extract text and correct language detection for previously indexed local HTML files. Existing remote HTML snapshots must be imported again from the source files.

The same handlers process snapshots created with `nogon import file`. These imports are stored as remote file documents. The client sends prepared text, metadata, and any HTML preview content to the server.

## External PDF Parser

Nogon uses its built in PDF reader by default. To make Poppler available in Instance settings, install `pdftotext` and add a named parser to your main configuration.

```yaml
indexer:
  pdf_parser:
    profiles:
      poppler:
        command: pdftotext
        args: ['-enc', 'UTF-8', '-', '-']
```

After editing the active file, select **Refresh settings**, then **Reload configuration**, or run `nogon reload`. If this is a new configuration file, restart Nogon with `--config FILENAME`.

Open **Instance settings → Indexer → PDF extraction**. Choose **poppler**, set the timeout if needed, and select **Save and apply**. Choose **Built in** to switch back. You can add more named parsers under `profiles`. Switch away from a selected profile before removing it.

An existing `pdf_parser.command` and its `args` appear as **Configured command** and stay selected until you choose another reader. To set the selection in the main file, use `pdf_parser.selected` with a profile name, `builtin`, or `configured` for the existing command. Setting the selection or timeout in the main file locks that field in Instance settings.

The command must read PDF bytes from standard input and write plain UTF 8 text to standard output. It runs directly, with each `args` entry passed literally. Use an executable wrapper script for parsers that need a filename or produce a different output format.

Install the command on the server for browser uploads and watched directories. For a container deployment, install it inside the container. A remote `nogon import file` uses the parser installed and selected on the client. Restart a running `nogon import file --watch` command to apply client configuration changes.

`timeout` is a positive number of seconds and defaults to 30. Failed commands, empty text, invalid UTF 8, and output larger than 32 MiB reject the PDF. Nogon does not retry with its built in reader. Standard error is discarded because it can contain document text.

To extract text from previously stored PDFs with a different parser, import or submit them again. For watched local PDFs, use `nogon reindex`.

## Directory Filters

The `filetypes` setting on a watched directory is an extension filter. Use names without the leading dot.

```yaml
indexer:
  directories:
    - path: '~/Documents'
      label: 'documents'
      filetypes: ['pdf', 'docx', 'md', 'txt']
```

If `filetypes` is omitted, Nogon considers every file that passes the other directory rules. Specialized handlers run first, then valid UTF 8 text files are indexed as plain text.

Other directory rules still apply:

| Rule                         | Behavior                                                                                  |
| ---------------------------- | ----------------------------------------------------------------------------------------- |
| `label`                      | Applies the same searchable label to every file indexed from the directory.               |
| `include_hidden`             | Hidden files and directories are skipped unless this is enabled.                          |
| `excludes`                   | Matching paths are skipped.                                                               |
| `patterns`                   | When set, only matching files are considered.                                             |
| `indexer.max_file_size_mb`   | Files above the configured size limit are skipped.                                        |
| `sensitive_content_patterns` | Matching files are rejected unless the indexing path explicitly allows sensitive content. |

The file size limit also applies to saved HTML pages with source URLs. Files that grow beyond the limit while being read are rejected.

For watched files and imported snapshots, each extracted text, title, and HTML preview is limited to 32 MiB. Plain text, HTML, Markdown, and Org source files also have a 32 MiB limit. DOCX files may contain at most 64 MiB of uncompressed content in total, including images. These extraction limits still apply when you increase `indexer.max_file_size_mb`.

## Import Formats

The `nogon import file` command accepts these file formats:

| File type           | Extensions                 | Behavior                                                     |
| ------------------- | -------------------------- | ------------------------------------------------------------ |
| Nogon JSON export   | `.json`                    | Imports documents previously written by `nogon export`.      |
| 7z archive          | `.7z`                      | Imports a compressed Nogon JSON export.                      |
| Saved HTML page     | `.html`, `.htm`            | Extracts the original page URL when present.                 |
| Local file snapshot | Any supported local format | Extracts content locally and submits a remote file document. |

When importing a directory, Nogon reads matching files recursively. With no input path, it uses every configured watched directory and applies its filters. This creates remote file snapshots and is intended for directories that the command line client can access but the server cannot. Add `--watch` to keep importing new and changed snapshots while the command runs. Watch mode skips Nogon exports, 7z archives, and HTML with source URL metadata. Source removals retain the indexed snapshots. See [Importing Documents](import) for watch mode details.

Use `nogon import file` to create snapshots of the PDF, DOCX, Markdown, Org mode, HTML without a source URL, and plain text formats listed under local file indexing. Extraction occurs on the client, so this also works when the server cannot access the filesystem.
