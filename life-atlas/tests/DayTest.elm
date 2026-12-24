module DayTest exposing (suite)

import Atlas.Day as Day
import Atlas.Sync as Sync
import Expect
import Helpers exposing (day)
import Test exposing (Test, describe, test)


range : String -> String -> Day.Range
range a b =
    { start = day a, end = day b }


showRange : Day.Range -> ( String, String )
showRange r =
    ( Day.toString r.start, Day.toString r.end )


suite : Test
suite =
    describe "Atlas.Day"
        [ describe "fromString / toString"
            [ test "round-trips" <|
                \_ -> Day.fromString "2026-10-01" |> Maybe.map Day.toString |> Expect.equal (Just "2026-10-01")
            , test "rejects malformed and impossible dates" <|
                \_ ->
                    [ "2026-10-1", "2026-13-01", "2026-02-29", "2026-04-31", "26-10-01", "" ]
                        |> List.map Day.fromString
                        |> Expect.equal (List.repeat 6 Nothing)
            , test "accepts leap days" <|
                \_ -> Day.fromString "2028-02-29" |> Maybe.map Day.toString |> Expect.equal (Just "2028-02-29")
            ]
        , describe "add"
            [ test "crosses month and year boundaries" <|
                \_ ->
                    [ Day.add 1 (day "2026-09-30"), Day.add -1 (day "2026-01-01"), Day.add 1 (day "2028-02-28") ]
                        |> List.map Day.toString
                        |> Expect.equal [ "2026-10-01", "2025-12-31", "2028-02-29" ]
            , test "counts days exactly over long spans" <|
                \_ -> Day.diff (day "1970-01-01") (day "2026-10-01") |> Expect.equal 20727
            ]
        , describe "weekday"
            [ test "counts from Monday, also before 1970" <|
                \_ ->
                    [ "1969-12-29", "1970-01-01", "2026-10-01", "2026-11-28", "2026-11-29", "2026-11-30" ]
                        |> List.map (day >> Day.weekday)
                        |> Expect.equal [ 0, 3, 3, 5, 6, 0 ]
            ]
        , describe "monthsIn"
            [ test "lists every touched month" <|
                \_ ->
                    [ range "2026-09-02" "2026-10-01", range "2025-12-31" "2026-02-01", range "2026-10-01" "2026-10-01" ]
                        |> List.map (Day.monthsIn >> List.map Day.monthToString)
                        |> Expect.equal [ [ "2026-09", "2026-10" ], [ "2025-12", "2026-01", "2026-02" ], [ "2026-10" ] ]
            ]
        , describe "chunk"
            [ test "splits into consecutive pieces" <|
                \_ ->
                    Day.chunk 7 (range "2026-09-01" "2026-09-16")
                        |> List.map showRange
                        |> Expect.equal
                            [ ( "2026-09-01", "2026-09-07" ), ( "2026-09-08", "2026-09-14" ), ( "2026-09-15", "2026-09-16" ) ]
            , test "returns one chunk for a single day" <|
                \_ -> Day.chunk 7 (range "2026-09-01" "2026-09-01") |> List.map showRange |> Expect.equal [ ( "2026-09-01", "2026-09-01" ) ]
            ]
        , describe "syncWindow"
            [ test "covers initialDays including today on the first run" <|
                \_ ->
                    Sync.syncWindow { today = day "2026-10-01", lastSync = Nothing, initialDays = 30, overlapDays = 7 }
                        |> showRange
                        |> Expect.equal ( "2026-09-02", "2026-10-01" )
            , test "goes back overlapDays before the last sync" <|
                \_ ->
                    Sync.syncWindow { today = day "2026-10-01", lastSync = Just (day "2026-09-20"), initialDays = 30, overlapDays = 7 }
                        |> showRange
                        |> Expect.equal ( "2026-09-13", "2026-10-01" )
            , test "still re-fetches overlapDays when synced earlier today" <|
                \_ ->
                    Sync.syncWindow { today = day "2026-10-01", lastSync = Just (day "2026-10-01"), initialDays = 30, overlapDays = 7 }
                        |> showRange
                        |> Expect.equal ( "2026-09-24", "2026-10-01" )
            ]
        , describe "plan"
            [ test "asks one more day for daily collections and chunks heart rate" <|
                \_ ->
                    Sync.plan (always (range "2026-09-01" "2026-09-10"))
                        |> List.map (\r -> r.params)
                        |> Expect.equal
                            [ [ ( "start_date", "2026-09-01" ), ( "end_date", "2026-09-11" ) ]
                            , [ ( "start_date", "2026-09-01" ), ( "end_date", "2026-09-11" ) ]
                            , [ ( "start_date", "2026-09-01" ), ( "end_date", "2026-09-11" ) ]
                            , [ ( "start_date", "2026-09-01" ), ( "end_date", "2026-09-11" ) ]
                            , [ ( "start_date", "2026-09-01" ), ( "end_date", "2026-09-11" ) ]
                            , [ ( "start_date", "2026-09-01" ), ( "end_date", "2026-09-11" ) ]
                            , [ ( "start_datetime", "2026-09-01T00:00:00+00:00" ), ( "end_datetime", "2026-09-08T00:00:00+00:00" ) ]
                            , [ ( "start_datetime", "2026-09-08T00:00:00+00:00" ), ( "end_datetime", "2026-09-11T00:00:00+00:00" ) ]
                            ]
            ]
        ]
