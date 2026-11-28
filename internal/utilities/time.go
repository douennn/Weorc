package utilities

import "time"

// TimeFormat is the canonical timestamp format the schema stores: ISO-8601
// UTC with milliseconds. Owned here; test fakes build on it so a format drift
// breaks one const, not two copies.
const TimeFormat = "2006-01-02T15:04:05.000Z"

// NowISO is a timestamp in the canonical format.
func NowISO() string { return time.Now().UTC().Format(TimeFormat) }
