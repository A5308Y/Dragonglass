module TimelineTest exposing (suite)

import Atlas.Day as Day
import Atlas.Tags as Tags exposing (Tag)
import Atlas.Timeline as Timeline exposing (Stage(..))
import Atlas.Zone as Zone exposing (Zone)
import Expect
import Helpers exposing (day)
import Json.Encode as E
import Test exposing (Test, describe, test)


{-| Europe/Berlin around the end of summer time: +02:00 until
2026-10-25T01:00Z, then +01:00.
-}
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


clockAt : Zone -> Int -> String
clockAt zone ms =
    let
        local =
            Zone.toLocal zone ms
    in
    Day.toString local.day ++ " " ++ Tags.clockToString (Tags.clockFromMinutes local.minutes)


tag : String -> String -> Maybe String -> Maybe String -> Tag
tag id d start end =
    { id = id
    , tagType = id
    , day = day d
    , span = { start = Maybe.andThen Tags.clockFromString start, end = Maybe.andThen Tags.clockFromString end }
    , note = ""
    , updatedAt = 1
    , deleted = False
    }


suite : Test
suite =
    describe "Timeline"
        [ describe "Zone"
            [ test "parses ISO timestamps with offsets and fractions" <|
                \_ ->
                    [ "2026-09-30T23:41:12+02:00", "2026-09-30T21:41:12Z", "2026-09-30T21:41:12.500+00:00", "2026-09-30T21:41:12+0000" ]
                        |> List.map Zone.isoToMillis
                        |> List.map (Maybe.map (\ms -> ms - modBy 1000 ms))
                        |> Expect.equal (List.repeat 4 (Just (iso "2026-09-30T21:41:12Z")))
            , test "rejects malformed timestamps" <|
                \_ -> [ "2026-09-30 21:41:12Z", "2026-09-30T21:41", "" ] |> List.map Zone.isoToMillis |> Expect.equal [ Nothing, Nothing, Nothing ]
            , test "converts to local time on both sides of a DST change" <|
                \_ ->
                    [ iso "2026-10-24T22:30:00Z", iso "2026-10-25T22:30:00Z" ]
                        |> List.map (clockAt berlin)
                        |> Expect.equal [ "2026-10-25 00:30", "2026-10-25 23:30" ]
            , test "converts local wall-clock time back" <|
                \_ ->
                    [ Zone.fromLocal berlin (day "2026-10-24") (18 * 60), Zone.fromLocal berlin (day "2026-10-26") 0 ]
                        |> Expect.equal [ iso "2026-10-24T16:00:00Z", iso "2026-10-25T23:00:00Z" ]
            , test "names weekdays" <|
                \_ -> [ "2026-10-01", "2026-10-04" ] |> List.map (day >> Zone.weekdayName) |> Expect.equal [ "Thu", "Sun" ]
            ]
        , describe "dayWindow"
            [ test "runs from 18:00 the evening before to midnight, 31 hours over the DST change" <|
                \_ ->
                    let
                        w =
                            Timeline.dayWindow berlin (day "2026-10-25")
                    in
                    ( clockAt berlin w.start, clockAt berlin w.end, (w.end - w.start) // 3600000 )
                        |> Expect.equal ( "2026-10-24 18:00", "2026-10-26 00:00", 31 )
            ]
        , describe "hypnogram"
            [ test "merges 5-minute phases into runs and skips unknown ones" <|
                \_ ->
                    Timeline.hypnogram
                        (E.object [ ( "bedtime_start", E.string "2026-09-30T23:00:00+02:00" ), ( "sleep_phase_5_min", E.string "4422x1" ) ])
                        |> List.map (\s -> ( clockAt berlin s.start, clockAt berlin s.end, s.stage ))
                        |> Expect.equal
                            [ ( "2026-09-30 23:00", "2026-09-30 23:10", Awake )
                            , ( "2026-09-30 23:10", "2026-09-30 23:20", Light )
                            , ( "2026-09-30 23:25", "2026-09-30 23:30", Deep )
                            ]
            ]
        , describe "heart rate"
            [ test "splits the line where samples are more than 20 minutes apart" <|
                \_ ->
                    Timeline.runs [ { time = 0, bpm = 50 }, { time = 300000, bpm = 51 }, { time = 3000000, bpm = 60 } ]
                        |> List.map (List.map .bpm)
                        |> Expect.equal [ [ 50, 51 ], [ 60 ] ]
            , test "smooths with a centered window, using what is there at the edges" <|
                \_ ->
                    -- Samples every 5 minutes; a 15-minute window covers each neighbour.
                    Timeline.smooth 15 (List.indexedMap (\i bpm -> { time = i * 300000, bpm = bpm }) [ 60, 90, 60, 60 ])
                        |> List.map (List.map .bpm)
                        |> Expect.equal [ [ 75, 70, 70, 60 ] ]
            , test "never averages across a gap" <|
                \_ ->
                    Timeline.smooth 60 [ { time = 0, bpm = 50 }, { time = 300000, bpm = 52 }, { time = 3000000, bpm = 90 } ]
                        |> List.map (List.map .bpm)
                        |> Expect.equal [ [ 51, 51 ], [ 90 ] ]
            , test "finds the nearest sample within ten minutes" <|
                \_ ->
                    let
                        points =
                            [ { time = 0, bpm = 50 }, { time = 300000, bpm = 51 } ]
                    in
                    ( Timeline.nearest points 200000 |> Maybe.map .bpm, Timeline.nearest points 1000000 )
                        |> Expect.equal ( Just 51, Nothing )
            , test "scales the axis to multiples of ten" <|
                \_ ->
                    Timeline.bpmScale [ { time = 0, bpm = 47 }, { time = 1, bpm = 112 } ]
                        |> Expect.equal { min = 40, max = 120, ticks = [ 40, 60, 80, 100, 120 ] }
            , test "uses finer ticks for a narrow range" <|
                \_ ->
                    Timeline.bpmScale [ { time = 0, bpm = 52 }, { time = 1, bpm = 68 } ]
                        |> Expect.equal { min = 50, max = 70, ticks = [ 50, 60, 70 ] }
            ]
        , describe "placeTags"
            [ test "puts overlapping tags in separate lanes and reuses free ones" <|
                \_ ->
                    Timeline.placeTags berlin
                        (Timeline.dayWindow berlin (day "2026-10-02"))
                        (\_ -> 0)
                        [ tag "a" "2026-10-02" (Just "19:00") (Just "22:00")
                        , tag "b" "2026-10-02" (Just "20:00") Nothing
                        , tag "c" "2026-10-02" (Just "22:30") (Just "23:00")
                        , tag "all-day" "2026-10-02" Nothing Nothing
                        , tag "elsewhere" "2026-10-05" (Just "10:00") Nothing
                        ]
                        |> List.map (\p -> ( p.tag.id, p.lane ))
                        |> Expect.equal [ ( "a", 0 ), ( "b", 1 ), ( "c", 0 ) ]
            , test "keeps a short tag's label clear of the next tag" <|
                \_ ->
                    let
                        place room =
                            Timeline.placeTags berlin
                                (Timeline.dayWindow berlin (day "2026-10-02"))
                                (\_ -> room)
                                [ tag "tennis" "2026-10-02" (Just "18:00") (Just "18:40")
                                , tag "alcohol" "2026-10-02" (Just "18:45") (Just "19:00")
                                , tag "late" "2026-10-02" (Just "21:00") (Just "23:00")
                                ]
                                |> List.map (\p -> ( p.tag.id, p.lane ))
                    in
                    -- With labels needing an hour, tennis's label (18:40–19:40) blocks alcohol,
                    -- and alcohol's (19:00–20:00) still leaves room for "late" at 21:00.
                    ( place 0, place (60 * 60000) )
                        |> Expect.equal
                            ( [ ( "tennis", 0 ), ( "alcohol", 0 ), ( "late", 0 ) ]
                            , [ ( "tennis", 0 ), ( "alcohol", 1 ), ( "late", 0 ) ]
                            )
            , test "runs a span past midnight when it ends before it starts" <|
                \_ ->
                    Timeline.placeTags berlin (Timeline.dayWindow berlin (day "2026-10-02")) (\_ -> 0) [ tag "late" "2026-10-01" (Just "22:00") (Just "01:00") ]
                        |> List.map (\p -> ( clockAt berlin p.start, Maybe.map (clockAt berlin) p.end ))
                        |> Expect.equal [ ( "2026-10-01 22:00", Just "2026-10-02 01:00" ) ]
            ]
        , describe "selectionToDraft"
            [ test "snaps to 5 minutes and uses the start's day" <|
                \_ ->
                    Timeline.selectionToDraft berlin (iso "2026-10-01T20:58:00Z") (iso "2026-10-01T23:31:00Z")
                        |> (\d -> ( Day.toString d.day, d.time ))
                        |> Expect.equal ( "2026-10-01", "23:00-01:30" )
            , test "gives a point for an empty selection" <|
                \_ ->
                    Timeline.selectionToDraft berlin (iso "2026-10-01T10:00:00Z") (iso "2026-10-01T10:01:00Z")
                        |> .time
                        |> Expect.equal "12:00"
            ]
        , test "hourTicks labels local hours every three hours" <|
            \_ ->
                Timeline.hourTicks berlin (Timeline.dayWindow berlin (day "2026-10-02")) 3
                    |> List.map Tuple.second
                    |> Expect.equal [ "18:00", "21:00", "00:00", "03:00", "06:00", "09:00", "12:00", "15:00", "18:00", "21:00", "00:00" ]
        ]
