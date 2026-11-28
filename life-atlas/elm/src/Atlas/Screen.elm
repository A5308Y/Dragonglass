module Atlas.Screen exposing
    ( DayStats
    , Event
    , Input
    , Kind(..)
    , Log
    , conditions
    , covered
    , dayStats
    , emptyLog
    , inputDecoder
    , merge
    , minutesIn
    , parseLog
    , parsePmset
    , pmsetStart
    , serialize
    , sessions
    )

{-| When this Mac's display was on, from macOS's power log (`pmset -g log`),
which keeps about a week. The plugin copies it into Life Atlas/screen-mac.log, so the
history grows beyond that.

The log also records which periods it is complete for ("covered"). A stretch
the plugin never saw (Obsidian not run for longer than macOS keeps its log)
then counts as unknown instead of "screen off".

A display that turns off by itself after the display-sleep timer counts as on
until then; locking or closing the lid ends a session right away.

-}

import Dict exposing (Dict)
import Json.Decode as D
import Atlas.Day as Day exposing (Day)
import Atlas.Timeline exposing (Interval)
import Atlas.Zone as Zone exposing (Zone)


type Kind
    = On
    | Off


type alias Event =
    { time : Int, kind : Kind }


type alias Log =
    { events : List Event
    , covered : List Interval
    }


emptyLog : Log
emptyLog =
    { events = [], covered = [] }



-- PMSET


{-| The display events of `pmset -g log` output, e.g.
`2026-10-05 05:44:55 +0200 Notification  Display is turned on`.
-}
parsePmset : Zone -> String -> List Event
parsePmset zone text =
    String.lines text
        |> List.filterMap
            (\line ->
                let
                    kind =
                        if String.contains "Display is turned on" line then
                            Just On

                        else if String.contains "Display is turned off" line then
                            Just Off

                        else
                            Nothing
                in
                Maybe.map2 Event (Zone.parseTimestamp zone (String.left 25 line)) kind
            )
        |> List.sortBy .time


{-| The first time in pmset's output: macOS's log is complete from there on.
-}
pmsetStart : Zone -> String -> Maybe Int
pmsetStart zone text =
    String.lines text
        |> List.filterMap (String.left 25 >> Zone.parseTimestamp zone)
        |> List.head



-- THE VAULT LOG


{-| Lines `on <time>`, `off <time>` and `covered <from> <to>`, ISO 8601.
Anything else (the header, hand edits) is skipped.
-}
parseLog : String -> Log
parseLog text =
    let
        parseLine line ( events, coveredSpans ) =
            case String.words line of
                [ "on", t ] ->
                    ( add On t events, coveredSpans )

                [ "off", t ] ->
                    ( add Off t events, coveredSpans )

                [ "covered", from, to ] ->
                    case ( Zone.isoToMillis from, Zone.isoToMillis to ) of
                        ( Just a, Just b ) ->
                            ( events, { start = a, end = b } :: coveredSpans )

                        _ ->
                            ( events, coveredSpans )

                _ ->
                    ( events, coveredSpans )

        add kind t events =
            case Zone.isoToMillis t of
                Just ms ->
                    { time = ms, kind = kind } :: events

                Nothing ->
                    events

        ( parsedEvents, parsedCovered ) =
            List.foldl parseLine ( [], [] ) (String.lines text)
    in
    merge emptyLog { events = parsedEvents, covered = parsedCovered }


{-| The union of two logs: events without duplicates, covered periods joined.
-}
merge : Log -> Log -> Log
merge a b =
    { events =
        (a.events ++ b.events)
            |> List.map (\e -> ( ( e.time, kindKey e.kind ), e ))
            |> Dict.fromList
            |> Dict.values
    , covered = union (a.covered ++ b.covered)
    }


kindKey : Kind -> Int
kindKey kind =
    case kind of
        On ->
            1

        Off ->
            0


union : List Interval -> List Interval
union intervals =
    intervals
        |> List.sortBy .start
        |> List.foldl
            (\i acc ->
                case acc of
                    last :: rest ->
                        if i.start <= last.end then
                            { last | end = max last.end i.end } :: rest

                        else
                            i :: acc

                    [] ->
                        [ i ]
            )
            []
        |> List.reverse


{-| One line per event, times in UTC so the file never depends on the zone.
-}
serialize : Log -> String
serialize log =
    let
        time ms =
            let
                local =
                    Zone.toLocal Zone.utc ms

                -- modBy first: `//` on epoch milliseconds would overflow 32 bits.
                seconds =
                    modBy 60000 ms // 1000
            in
            Day.toString local.day
                ++ "T"
                ++ String.padLeft 2 '0' (String.fromInt (local.minutes // 60))
                ++ ":"
                ++ String.padLeft 2 '0' (String.fromInt (modBy 60 local.minutes))
                ++ ":"
                ++ String.padLeft 2 '0' (String.fromInt seconds)
                ++ "Z"

        eventLine e =
            (case e.kind of
                On ->
                    "on "

                Off ->
                    "off "
            )
                ++ time e.time
    in
    String.join "\n"
        ("# This Mac's display on/off, copied from pmset by the Oura plugin. \"covered\": periods the log is complete for."
            :: List.map (\c -> "covered " ++ time c.start ++ " " ++ time c.end) log.covered
            ++ List.map eventLine log.events
        )
        ++ "\n"



-- SESSIONS


{-| Display-on stretches. An "on" while already on (a missed "off") keeps the
session going; a session still open runs until `now`.
-}
sessions : Int -> List Event -> List Interval
sessions now events =
    let
        step e ( open, done ) =
            case ( e.kind, open ) of
                ( On, Nothing ) ->
                    ( Just e.time, done )

                ( On, Just _ ) ->
                    ( open, done )

                ( Off, Just start ) ->
                    ( Nothing, { start = start, end = e.time } :: done )

                ( Off, Nothing ) ->
                    ( Nothing, done )

        ( stillOpen, closed ) =
            List.foldl step ( Nothing, [] ) (List.sortBy .time events)
    in
    List.reverse closed
        ++ (case stillOpen of
                Just start ->
                    [ { start = start, end = max start now } ]

                Nothing ->
                    []
           )


minutesIn : List Interval -> Interval -> Int
minutesIn list interval =
    list
        |> List.map (\s -> max 0 (min s.end interval.end - max s.start interval.start))
        |> List.sum
        |> (\ms -> round (toFloat ms / 60000))


{-| Whether the log is complete for all of `interval`, up to `now`.
-}
covered : Int -> List Interval -> Interval -> Bool
covered now coveredSpans interval =
    let
        end =
            min interval.end now
    in
    end
        <= interval.start
        || List.any (\c -> c.start <= interval.start && c.end >= end) coveredSpans



-- PER DAY


{-| Screen minutes of a day: in all of it, after 21:00 (until 4:00 the next
morning), and in the hour before going to bed, when the bedtime of the night
after is known. `Nothing` where the log isn't complete.
-}
type alias DayStats =
    { total : Maybe Int
    , after21 : Maybe Int
    , after22 : Maybe Int
    , beforeBed : Maybe Int
    }


type alias Input =
    { log : Log, zone : Zone, now : Int }


inputDecoder : D.Decoder Input
inputDecoder =
    D.map3 Input
        (D.field "log" D.string |> D.map parseLog)
        (D.field "zone" Zone.decoder)
        (D.field "now" D.int)


dayStats : Input -> Maybe Int -> Day -> DayStats
dayStats input =
    statsWith (prepare input)


{-| What every day's stats need from the whole log, worked out once: building
the sessions per day made the report's cost grow with days times events.
-}
type alias Prepared =
    { input : Input, horizon : Int, on : List Interval }


prepare : Input -> Prepared
prepare input =
    let
        -- What the log knows about reaches up to its last copy, not to this
        -- very moment; today is measured up to there.
        horizon =
            input.log.covered |> List.map .end |> List.maximum |> Maybe.withDefault input.now |> min input.now
    in
    { input = input, horizon = horizon, on = sessions horizon input.log.events }


statsWith : Prepared -> Maybe Int -> Day -> DayStats
statsWith { input, horizon, on } bedtime day =
    let
        local d minutes =
            Zone.fromLocal input.zone d minutes

        measure interval =
            if interval.start < horizon && covered horizon input.log.covered interval then
                Just (minutesIn on interval)

            else
                Nothing

        nextMorning =
            local (Day.add 1 day) (4 * 60)
    in
    { total = measure { start = local day 0, end = local (Day.add 1 day) 0 }
    , after21 = measure { start = local day (21 * 60), end = nextMorning }
    , after22 = measure { start = local day (22 * 60), end = nextMorning }
    , beforeBed = bedtime |> Maybe.andThen (\b -> measure { start = b - 3600000, end = b })
    }


{-| Yes/no facts per day for the tag report. `bedtimeAfter` gives the bedtime
of the night after a day.
-}
conditions : Input -> (Day -> Maybe Int) -> List Day -> List { name : String, description : String, days : Dict Int Bool }
conditions input bedtimeAfter days =
    let
        prepared =
            prepare input

        stats =
            List.map (\day -> ( Day.toInt day, statsWith prepared (bedtimeAfter day) day )) days

        condition name description get =
            { name = name
            , description = description
            , days = stats |> List.filterMap (\( d, s ) -> get s |> Maybe.map (\m -> ( d, m >= 15 ))) |> Dict.fromList
            }
    in
    [ condition "screen after 22:00 (Mac)" "at least 15 minutes with this Mac's display on between 22:00 and 4:00" .after22
    , condition "screen in the hour before bed (Mac)" "at least 15 minutes with this Mac's display on in the hour before going to bed" .beforeBed
    ]
