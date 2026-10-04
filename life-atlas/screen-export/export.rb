# Oura Screen Export: copies this Mac's app sessions from Screen Time's
# database (last 35 days) to a file the Obsidian Oura plugin reads.
# It only reads. It needs Full Disk Access, granted to the "Oura Screen
# Export" app that runs it (see scripts/build-screen-export.sh).
require "fileutils"
require "open3"
require "time"

DB = ENV.fetch("OURA_SCREEN_DB", File.expand_path("~/Library/Application Support/Knowledge/knowledgeC.db"))
OUT = ENV.fetch("OURA_SCREEN_OUT", File.expand_path("~/Library/Application Support/obsidian-oura/screen-mac.tsv"))
APPLE_EPOCH = 978_307_200 # 2001-01-01, where Apple's timestamps start

QUERY = <<~SQL
  SELECT o.ZVALUESTRING,
         CAST(o.ZSTARTDATE + #{APPLE_EPOCH} AS INTEGER),
         CAST(o.ZENDDATE + #{APPLE_EPOCH} AS INTEGER)
  FROM ZOBJECT o LEFT JOIN ZSOURCE s ON o.ZSOURCE = s.Z_PK
  WHERE o.ZSTREAMNAME = '/app/usage'
    AND s.ZDEVICEID IS NULL -- this Mac only, not synced devices
    AND o.ZSTARTDATE > strftime('%s', 'now', '-35 days') - #{APPLE_EPOCH}
  ORDER BY o.ZSTARTDATE;
SQL

FileUtils.mkdir_p(File.dirname(OUT))
rows, error, status = Open3.capture3("/usr/bin/sqlite3", "-readonly", "-separator", "\t", DB, QUERY)

# Run from an app there's no terminal, so problems go to a file the plugin shows.
unless status.success?
  File.write("#{OUT}.error", "#{Time.now.utc.iso8601} sqlite3 failed: #{error.strip}\n")
  exit 1
end

File.write("#{OUT}.tmp", "# bundle id, start, end (Unix seconds); exported #{Time.now.utc.iso8601}\n#{rows}")
File.rename("#{OUT}.tmp", OUT)
FileUtils.rm_f("#{OUT}.error")
