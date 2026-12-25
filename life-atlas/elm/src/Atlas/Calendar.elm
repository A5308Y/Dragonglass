module Atlas.Calendar exposing
    ( Event
    , Fetched
    , MonthFile
    , Plan
    , When(..)
    , allDayOn
    , applyFetched
    , filesDecoder
    , interval
    , isoString
    , monthOf
    , parseFile
    , parseResponse
    , plan
    , serializeFile
    , timedIn
    )

{-| Events from Google Calendar, read through the Apps Script bridge that
Dragonglass deploys (its read-only `list` operation), and stored as
Life Atlas/calendar/YYYY-MM.json.

A timed event is filed under the UTC month it starts in, an all-day event
under the month of its first day.

-}

import Atlas.Day as Day exposing (Day, Month, Range)
import Atlas.Timeline exposing (Interval)
import Atlas.Zone as Zone exposing (Zone)
import Dict
import Json.Decode as D
import Json.Encode as E


type When
    = Timed Interval
      -- Days inclusive.
    | AllDay { first : Day, last : Day }


type alias Event =
    { calendarId : String
    , calendar : String
    , id : String
    , title : String
    , when : When
    }


{-| The epoch ms an event covers; an all-day event runs from local midnight to midnight.
-}
interval : Zone -> Event -> Interval
interval zone event =
    case event.when of
        Timed i ->
            i

        AllDay days ->
            { start = Zone.fromLocal zone days.first 0, end = Zone.fromLocal zone (Day.add 1 days.last) 0 }


monthOf : Event -> Month
monthOf event =
    case event.when of
        Timed i ->
            (Zone.toLocal Zone.utc i.start).day |> Day.monthOf

        AllDay days ->
            Day.monthOf days.first


{-| Timed events overlapping a window, with their times.
-}
timedIn : Interval -> List Event -> List ( Event, Interval )
timedIn window =
    List.filterMap
        (\event ->
            case event.when of
                Timed i ->
                    if i.end > window.start && i.start < window.end then
                        Just ( event, i )

                    else
                        Nothing

                AllDay _ ->
                    Nothing
        )


allDayOn : Day -> List Event -> List Event
allDayOn day =
    List.filter
        (\event ->
            case event.when of
                AllDay days ->
                    Day.inRange { start = days.first, end = days.last } day

                Timed _ ->
                    False
        )



-- PLAN


type alias Plan =
    { range : Range
    , timeMin : Int
    , timeMax : Int
    , months : List Month
    }


{-| What an import fetches: the import window, but at most 90 days back, and
two weeks ahead so upcoming events show. The months are the ones its events
can be filed under (an event already running at the start began earlier).
-}
plan : Zone -> Day -> Range -> Plan
plan zone today window =
    let
        range =
            { start = maxDay window.start (Day.add -90 today)
            , end = maxDay window.end (Day.add 14 today)
            }
    in
    { range = range
    , timeMin = Zone.fromLocal zone range.start 0
    , timeMax = Zone.fromLocal zone (Day.add 1 range.end) 0
    , months = Day.monthsIn { range | start = Day.add -1 range.start }
    }


maxDay : Day -> Day -> Day
maxDay a b =
    if Day.toInt a > Day.toInt b then
        a

    else
        b



-- RESPONSES


{-| What one `list` call brought: the calendars read, their events, and the
calendars that failed with why.
-}
type alias Fetched =
    { calendars : List String
    , events : List Event
    , problems : List ( String, String )
    }


type CalendarResult
    = Read String (List Event)
    | Failed String String


{-| The bridge's reply: `{ ok, calendars: [ { calendarId, calendar, events } | { calendarId, error } ] }`,
or `{ ok: false, error }`. Events that don't parse are left out.
-}
parseResponse : D.Value -> Result String Fetched
parseResponse value =
    let
        calendarResult =
            D.field "calendarId" D.string
                |> D.andThen
                    (\calendarId ->
                        D.oneOf
                            [ D.field "error" D.string |> D.map (Failed calendarId)
                            , D.oneOf [ D.field "calendar" D.string, D.succeed calendarId ]
                                |> D.andThen
                                    (\name ->
                                        D.field "events" (D.list (D.maybe (responseEventDecoder calendarId name)))
                                            |> D.map (List.filterMap identity >> Read calendarId)
                                    )
                            ]
                    )

        collect results =
            List.foldr
                (\result acc ->
                    case result of
                        Read id events ->
                            { acc | calendars = id :: acc.calendars, events = events ++ acc.events }

                        Failed id problem ->
                            { acc | problems = ( id, problem ) :: acc.problems }
                )
                { calendars = [], events = [], problems = [] }
                results
    in
    case D.decodeValue (D.field "ok" D.bool) value of
        Ok True ->
            D.decodeValue (D.field "calendars" (D.list calendarResult)) value
                |> Result.map collect
                |> Result.mapError (\err -> "Unexpected reply from the calendar bridge: " ++ D.errorToString err)

        Ok False ->
            Err (D.decodeValue (D.field "error" D.string) value |> Result.withDefault "The calendar bridge reported an error.")

        Err _ ->
            Err "Unexpected reply from the calendar bridge."


responseEventDecoder : String -> String -> D.Decoder Event
responseEventDecoder calendarId calendar =
    D.map3
        (\id title when -> { calendarId = calendarId, calendar = calendar, id = id, title = title, when = when })
        (D.field "id" D.string)
        (D.oneOf [ D.field "summary" D.string, D.succeed "" ] |> D.map untitled)
        whenDecoder


untitled : String -> String
untitled title =
    if String.trim title == "" then
        "(No title)"

    else
        String.trim title


{-| `start`/`end` as RFC 3339 times, or for `allDay` as dates with an exclusive end.
-}
whenDecoder : D.Decoder When
whenDecoder =
    D.oneOf [ D.field "allDay" D.bool, D.succeed False ]
        |> D.andThen
            (\allDay ->
                if allDay then
                    D.map2
                        (\first end -> AllDay { first = first, last = maxDay first (Day.add -1 end) })
                        (D.field "start" Day.decoder)
                        (D.field "end" Day.decoder)

                else
                    D.map2 (\start end -> Timed { start = start, end = max start end })
                        (D.field "start" timeDecoder)
                        (D.field "end" timeDecoder)
            )


timeDecoder : D.Decoder Int
timeDecoder =
    D.string
        |> D.andThen
            (\s ->
                case Zone.isoToMillis s of
                    Just ms ->
                        D.succeed ms

                    Nothing ->
                        D.fail ("Not a time: " ++ s)
            )



-- MONTH FILES: Life Atlas/calendar/YYYY-MM.json


type alias MonthFile =
    { month : Month, events : List Event }


{-| Fold fetched events into a month file. Stored events of a calendar that
was read and that overlap the fetched time are replaced, so events deleted or
moved in Google disappear; everything else is kept.
-}
applyFetched : Zone -> Interval -> Fetched -> MonthFile -> MonthFile
applyFetched zone fetched result file =
    let
        covered event =
            let
                i =
                    interval zone event
            in
            List.member event.calendarId result.calendars && i.end > fetched.start && i.start < fetched.end

        key event =
            event.calendarId ++ "\n" ++ event.id
    in
    { file
        | events =
            (List.filter (not << covered) file.events ++ List.filter (\e -> monthOf e == file.month) result.events)
                |> List.map (\e -> ( key e, e ))
                |> Dict.fromList
                |> Dict.values
                |> List.sortBy (\e -> ( (interval zone e).start, e.title, key e ))
    }


parseFile : Month -> String -> Result String MonthFile
parseFile month text =
    D.decodeString
        (D.field "schema" D.int
            |> D.andThen
                (\schema ->
                    if schema == 1 then
                        D.field "events" (D.list (D.maybe fileEventDecoder))

                    else
                        D.fail "unknown schema"
                )
        )
        text
        |> Result.map (\events -> { month = month, events = List.filterMap identity events })
        |> Result.mapError (\_ -> "Unrecognised calendar file for " ++ Day.monthToString month)


fileEventDecoder : D.Decoder Event
fileEventDecoder =
    D.map5 Event
        (D.field "calendarId" D.string)
        (D.field "calendar" D.string)
        (D.field "id" D.string)
        (D.field "title" D.string)
        whenDecoder


{-| One event per line; times in UTC.
-}
serializeFile : MonthFile -> String
serializeFile file =
    let
        times event =
            case event.when of
                Timed i ->
                    [ ( "start", E.string (isoString i.start) ), ( "end", E.string (isoString i.end) ) ]

                AllDay days ->
                    [ ( "start", Day.encode days.first ), ( "end", Day.encode (Day.add 1 days.last) ), ( "allDay", E.bool True ) ]

        line event =
            E.encode 0
                (E.object
                    ([ ( "calendarId", E.string event.calendarId )
                     , ( "calendar", E.string event.calendar )
                     , ( "id", E.string event.id )
                     , ( "title", E.string event.title )
                     ]
                        ++ times event
                    )
                )

        body =
            case file.events of
                [] ->
                    "[]"

                events ->
                    "[\n    " ++ String.join ",\n    " (List.map line events) ++ "\n  ]"
    in
    "{\n  \"schema\": 1,\n  \"month\": " ++ E.encode 0 (Day.encodeMonth file.month) ++ ",\n  \"events\": " ++ body ++ "\n}\n"


{-| Epoch ms → "2026-11-28T09:30:00Z".
-}
isoString : Int -> String
isoString ms =
    let
        local =
            Zone.toLocal Zone.utc ms

        seconds =
            (ms - Zone.fromLocal Zone.utc local.day local.minutes) // 1000

        pad n =
            String.padLeft 2 '0' (String.fromInt n)
    in
    Day.toString local.day
        ++ "T"
        ++ pad (local.minutes // 60)
        ++ ":"
        ++ pad (modBy 60 local.minutes)
        ++ ":"
        ++ pad seconds
        ++ "Z"


{-| `{ "2026-11": text, … }` → all events in them; unreadable files are skipped,
so a damaged file only costs its own month.
-}
filesDecoder : D.Decoder (List Event)
filesDecoder =
    D.keyValuePairs D.string
        |> D.map
            (List.concatMap
                (\( name, text ) ->
                    Day.monthFromString name
                        |> Maybe.andThen (\month -> parseFile month text |> Result.toMaybe)
                        |> Maybe.map .events
                        |> Maybe.withDefault []
                )
            )
