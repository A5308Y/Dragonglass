module CalendarTest exposing (suite)

import Atlas.Calendar as Calendar exposing (Event, When(..))
import Atlas.Day as Day
import Atlas.Timeline as Timeline
import Atlas.Zone as Zone exposing (Zone)
import Expect
import Helpers exposing (day, month)
import Json.Encode as E
import Test exposing (Test, describe, test)


berlin : Zone
berlin =
    Zone.fromEras
        [ { start = iso "2026-10-01T00:00:00Z", offset = 120 }
        , { start = iso "2026-10-25T01:00:00Z", offset = 60 }
        ]


iso : String -> Int
iso s =
    case Zone.isoToMillis s of
        Just ms ->
            ms

        Nothing ->
            Debug.todo ("Bad timestamp in test: " ++ s)


timed : String -> String -> String -> String -> Event
timed calendarId id start end =
    { calendarId = calendarId, calendar = calendarId, id = id, title = id, when = Timed { start = iso start, end = iso end } }


calendarJson : String -> List ( String, String, String ) -> E.Value
calendarJson id events =
    E.object
        [ ( "calendarId", E.string id )
        , ( "calendar", E.string "Work" )
        , ( "events"
          , E.list
                (\( eventId, start, end ) ->
                    E.object [ ( "id", E.string eventId ), ( "summary", E.string eventId ), ( "start", E.string start ), ( "end", E.string end ), ( "allDay", E.bool False ) ]
                )
                events
          )
        ]


reply : List E.Value -> E.Value
reply calendars =
    E.object [ ( "ok", E.bool True ), ( "calendars", E.list identity calendars ) ]


suite : Test
suite =
    describe "Atlas.Calendar"
        [ describe "parseResponse"
            [ test "reads timed events with their offsets, and all-day events with an exclusive end" <|
                \_ ->
                    reply
                        [ E.object
                            [ ( "calendarId", E.string "primary" )
                            , ( "calendar", E.string "Me" )
                            , ( "events"
                              , E.list identity
                                    [ E.object [ ( "id", E.string "a" ), ( "summary", E.string " Dentist " ), ( "start", E.string "2026-10-02T09:00:00+02:00" ), ( "end", E.string "2026-10-02T09:30:00+02:00" ), ( "allDay", E.bool False ) ]
                                    , E.object [ ( "id", E.string "b" ), ( "summary", E.string "" ), ( "start", E.string "2026-10-03" ), ( "end", E.string "2026-10-05" ), ( "allDay", E.bool True ) ]
                                    ]
                              )
                            ]
                        ]
                        |> Calendar.parseResponse
                        |> Expect.equal
                            (Ok
                                { calendars = [ "primary" ]
                                , events =
                                    [ { calendarId = "primary", calendar = "Me", id = "a", title = "Dentist", when = Timed { start = iso "2026-10-02T07:00:00Z", end = iso "2026-10-02T07:30:00Z" } }
                                    , { calendarId = "primary", calendar = "Me", id = "b", title = "(No title)", when = AllDay { first = day "2026-10-03", last = day "2026-10-04" } }
                                    ]
                                , problems = []
                                }
                            )
            , test "keeps the calendars that worked when one fails" <|
                \_ ->
                    reply
                        [ calendarJson "work" [ ( "x", "2026-10-02T10:00:00Z", "2026-10-02T11:00:00Z" ) ]
                        , E.object [ ( "calendarId", E.string "typo" ), ( "error", E.string "Not Found" ) ]
                        ]
                        |> Calendar.parseResponse
                        |> Result.map (\f -> ( f.calendars, List.map .id f.events, f.problems ))
                        |> Expect.equal (Ok ( [ "work" ], [ "x" ], [ ( "typo", "Not Found" ) ] ))
            , test "passes on the bridge's error" <|
                \_ ->
                    E.object [ ( "ok", E.bool False ), ( "error", E.string "The shared secret is incorrect." ) ]
                        |> Calendar.parseResponse
                        |> Expect.equal (Err "The shared secret is incorrect.")
            ]
        , describe "applyFetched"
            [ test "replaces a read calendar's events in the fetched time and keeps the rest" <|
                \_ ->
                    let
                        file =
                            { month = month "2026-10"
                            , events =
                                [ timed "work" "old-before" "2026-10-01T08:00:00Z" "2026-10-01T09:00:00Z"
                                , timed "work" "deleted" "2026-10-10T08:00:00Z" "2026-10-10T09:00:00Z"
                                , timed "home" "other-calendar" "2026-10-10T10:00:00Z" "2026-10-10T11:00:00Z"
                                ]
                            }

                        fetched =
                            { calendars = [ "work" ]
                            , events =
                                [ timed "work" "new" "2026-10-11T08:00:00Z" "2026-10-11T09:00:00Z"
                                , timed "work" "next-month" "2026-11-02T08:00:00Z" "2026-11-02T09:00:00Z"
                                ]
                            , problems = []
                            }
                    in
                    -- "deleted" is gone from Google; "next-month" belongs in November's file.
                    Calendar.applyFetched berlin { start = iso "2026-10-05T00:00:00Z", end = iso "2026-11-05T00:00:00Z" } fetched file
                        |> .events
                        |> List.map .id
                        |> Expect.equal [ "old-before", "other-calendar", "new" ]
            , test "a moved event replaces its stored version" <|
                \_ ->
                    Calendar.applyFetched berlin
                        { start = iso "2026-10-01T00:00:00Z", end = iso "2026-10-31T00:00:00Z" }
                        { calendars = [ "work" ], events = [ timed "work" "a" "2026-10-03T08:00:00Z" "2026-10-03T09:00:00Z" ], problems = [] }
                        { month = month "2026-10", events = [ timed "work" "a" "2026-10-02T08:00:00Z" "2026-10-02T09:00:00Z" ] }
                        |> .events
                        |> List.map (Calendar.interval berlin >> .start)
                        |> Expect.equal [ iso "2026-10-03T08:00:00Z" ]
            ]
        , describe "files"
            [ test "round-trip through the month file" <|
                \_ ->
                    let
                        file =
                            { month = month "2026-10"
                            , events =
                                [ timed "work" "a" "2026-10-02T07:00:30Z" "2026-10-02T07:30:00Z"
                                , { calendarId = "primary", calendar = "Me", id = "b", title = "Trip \"north\"", when = AllDay { first = day "2026-10-03", last = day "2026-10-04" } }
                                ]
                            }
                    in
                    Calendar.serializeFile file
                        |> Calendar.parseFile (month "2026-10")
                        |> Expect.equal (Ok file)
            , test "writes times in UTC" <|
                \_ ->
                    Calendar.isoString (iso "2026-10-02T09:05:07+02:00")
                        |> Expect.equal "2026-10-02T07:05:07Z"
            ]
        , describe "plan"
            [ test "reaches two weeks ahead and at most 90 days back, from local midnight" <|
                \_ ->
                    Calendar.plan berlin (day "2026-10-20") { start = day "2026-01-01", end = day "2026-10-20" }
                        |> (\p -> ( p.range, Calendar.isoString p.timeMin, Calendar.isoString p.timeMax ))
                        |> Expect.equal
                            ( { start = day "2026-07-22", end = day "2026-11-03" }
                            , "2026-07-21T22:00:00Z"
                            , "2026-11-03T23:00:00Z"
                            )
            ]
        , describe "on the timeline"
            [ test "an all-day event covers its days across a DST change" <|
                \_ ->
                    let
                        event =
                            { calendarId = "c", calendar = "c", id = "x", title = "x", when = AllDay { first = day "2026-10-24", last = day "2026-10-25" } }
                    in
                    ( Calendar.interval berlin event
                    , List.map (\d -> List.length (Calendar.allDayOn (day d) [ event ])) [ "2026-10-23", "2026-10-24", "2026-10-25", "2026-10-26" ]
                    )
                        |> Expect.equal ( { start = iso "2026-10-23T22:00:00Z", end = iso "2026-10-25T23:00:00Z" }, [ 0, 1, 1, 0 ] )
            , test "timedIn keeps events overlapping the window" <|
                \_ ->
                    Calendar.timedIn { start = iso "2026-10-02T08:00:00Z", end = iso "2026-10-02T10:00:00Z" }
                        [ timed "c" "before" "2026-10-02T07:00:00Z" "2026-10-02T08:00:00Z"
                        , timed "c" "overlapping" "2026-10-02T07:30:00Z" "2026-10-02T08:30:00Z"
                        , timed "c" "after" "2026-10-02T10:00:00Z" "2026-10-02T11:00:00Z"
                        ]
                        |> List.map (Tuple.first >> .id)
                        |> Expect.equal [ "overlapping" ]
            , test "overlapping events get separate lanes" <|
                \_ ->
                    Timeline.lanes .start .end [ { start = 0, end = 10 }, { start = 5, end = 8 }, { start = 9, end = 12 }, { start = 10, end = 11 } ]
                        |> List.map Tuple.second
                        |> Expect.equal [ 0, 1, 1, 0 ]
            ]
        , test "files an event under its UTC start month" <|
            \_ ->
                Calendar.monthOf (timed "c" "x" "2026-10-31T23:30:00Z" "2026-11-01T00:30:00Z")
                    |> Day.monthToString
                    |> Expect.equal "2026-10"
        ]
