module StatsTest exposing (suite)

import Dict exposing (Dict)
import Expect
import Helpers exposing (day)
import Atlas.Day as Day
import Atlas.Report as Report
import Atlas.Stats as Stats exposing (TagAnalysis)
import Atlas.Summary as Summary exposing (NightMetrics)
import Atlas.Tags exposing (Tag)
import Test exposing (Test, describe, test)


metrics : Int -> NightMetrics
metrics score =
    { sleepScore = Just score
    , readiness = Nothing
    , hrv = Nothing
    , lowestHr = Nothing
    , averageHr = Nothing
    , totalSleep = Nothing
    , deepSleep = Nothing
    , remSleep = Nothing
    , latency = Nothing
    , efficiency = Nothing
    }


tag : String -> String -> Tag
tag tagType d =
    { id = tagType ++ "-" ++ d
    , tagType = tagType
    , day = day d
    , span = { start = Nothing, end = Nothing }
    , note = ""
    , updatedAt = 1
    , deleted = False
    }


range : Day.Range
range =
    { start = day "2026-09-01", end = day "2026-09-10" }


{-| Sleep score per Oura day; the night after day D is filed under D+1.
-}
nights : List ( String, Int ) -> Dict Int NightMetrics
nights scores =
    scores |> List.map (\( d, s ) -> ( Day.toInt (day d), metrics s )) |> Dict.fromList


{-| Score 80 every night of 2026-09-02..11, worse after the alcohol days (3rd and 6th).
-}
baseNights : Dict Int NightMetrics
baseNights =
    Day.days { start = day "2026-09-02", end = day "2026-09-11" }
        |> List.map (\d -> ( Day.toString d, 80 ))
        |> List.map
            (\( d, s ) ->
                if d == "2026-09-04" then
                    ( d, 60 )

                else if d == "2026-09-07" then
                    ( d, 62 )

                else
                    ( d, s )
            )
        |> nights


baseTags : List Tag
baseTags =
    [ tag "alcohol" "2026-09-03", tag "alcohol" "2026-09-06", tag "sauna" "2026-09-06" ]


options : Stats.Options
options =
    { excluded = [], baselineTaggedOnly = False, checkInTag = "nothing notable" }


sleepScore : TagAnalysis -> { withMean : Maybe Float, withN : Int, withoutMean : Maybe Float, withoutN : Int, diff : Maybe Float }
sleepScore a =
    case List.head a.nextNight of
        Just c ->
            { withMean = c.withMean, withN = c.withN, withoutMean = c.withoutMean, withoutN = c.withoutN, diff = c.diff }

        Nothing ->
            Debug.todo "no comparisons"


find : String -> List TagAnalysis -> TagAnalysis
find tagType analyses =
    case List.filter (\a -> a.tagType == tagType) analyses of
        a :: _ ->
            a

        [] ->
            Debug.todo ("no analysis for " ++ tagType)


firstMetric : Summary.Metric
firstMetric =
    case Summary.metrics of
        m :: _ ->
            m

        [] ->
            Debug.todo "no metrics"


suite : Test
suite =
    describe "Atlas.Stats"
        [ describe "statistics"
            [ test "mean and sample variance" <|
                \_ ->
                    ( ( Stats.mean [], Stats.mean [ 1, 2, 3 ] ), ( Stats.variance [ 5 ], Stats.variance [ 1, 2, 3 ] ) )
                        |> Expect.equal ( ( Nothing, Just 2 ), ( Nothing, Just 1 ) )
            , test "difference, interval and effect size" <|
                \_ ->
                    let
                        c =
                            Stats.compare firstMetric [ 70, 72, 74 ] [ 80, 82, 84 ]

                        lo =
                            c.ci |> Maybe.map Tuple.first |> Maybe.withDefault 0
                    in
                    Expect.all
                        [ \_ -> c.diff |> Expect.equal (Just -10)
                        , \_ -> lo |> Expect.within (Expect.Absolute 1.0e-9) (-10 - 1.96 * sqrt (4 / 3 + 4 / 3))
                        , \_ -> c.effect |> Maybe.withDefault 0 |> Expect.within (Expect.Absolute 1.0e-9) -5
                        , \_ -> Stats.isClear c |> Expect.equal True
                        ]
                        ()
            , test "no interval with fewer than two values per side" <|
                \_ ->
                    let
                        c =
                            Stats.compare firstMetric [ 70 ] [ 80, 82 ]
                    in
                    ( c.diff, c.ci, Stats.isClear c ) |> Expect.equal ( Just -11, Nothing, False )
            ]
        , describe "analyze"
            [ test "compares the night after each tagged day" <|
                \_ ->
                    Stats.analyze options range baseNights baseTags
                        |> find "alcohol"
                        |> (\a -> ( a.taggedDays, sleepScore a ))
                        |> Expect.equal ( 2, { withMean = Just 61, withN = 2, withoutMean = Just 80, withoutN = 8, diff = Just -19 } )
            , test "also looks one night later" <|
                \_ ->
                    Stats.analyze options range baseNights baseTags
                        |> find "alcohol"
                        |> .nightAfter
                        |> List.head
                        |> Maybe.map (\c -> ( c.withMean, c.withN ))
                        |> Expect.equal (Just ( Just 80, 2 ))
            , test "leaves out days with context tags, but still analyses the context tag" <|
                \_ ->
                    let
                        analyses =
                            Stats.analyze { options | excluded = [ "sick" ] } range baseNights (tag "sick" "2026-09-06" :: baseTags)
                    in
                    ( sleepScore (find "alcohol" analyses) |> (\s -> ( s.withN, s.withMean, s.withoutN )), (sleepScore (find "sick" analyses)).withN )
                        |> Expect.equal ( ( 1, Just 60, 8 ), 1 )
            , test "can restrict the baseline to tagged days" <|
                \_ ->
                    Stats.analyze { options | baselineTaggedOnly = True } range baseNights (tag "coffee" "2026-09-01" :: tag "coffee" "2026-09-02" :: baseTags)
                        |> find "alcohol"
                        |> sleepScore
                        |> (\s -> ( s.withN, s.withoutN ))
                        |> Expect.equal ( 2, 2 )
            , test "ignores deleted tags and tags outside the range, sorts by tagged days" <|
                \_ ->
                    let
                        deleted =
                            tag "late meal" "2026-09-05"
                    in
                    Stats.analyze options range baseNights ({ deleted | deleted = True } :: tag "nap" "2026-08-01" :: baseTags)
                        |> List.map .tagType
                        |> Expect.equal [ "alcohol", "sauna" ]
            ]
        , test "analyses a condition only on days where it is known" <|
            \_ ->
                Stats.analyzeConditions options
                    range
                    baseNights
                    [ tag "sick" "2026-09-06" ]
                    [ { name = "outside", days = Dict.fromList [ ( Day.toInt (day "2026-09-03"), True ), ( Day.toInt (day "2026-09-04"), False ), ( Day.toInt (day "2026-09-05"), False ) ] } ]
                    |> List.map (\a -> ( a.tagType, sleepScore a ))
                    |> Expect.equal [ ( "outside", { withMean = Just 60, withN = 1, withoutMean = Just 80, withoutN = 2, diff = Just -20 } ) ]
        , test "the check-in tag counts as a tagged day but gets no row" <|
            \_ ->
                Stats.analyze { options | baselineTaggedOnly = True }
                    range
                    baseNights
                    (tag "nothing notable" "2026-09-01" :: tag "nothing notable" "2026-09-02" :: baseTags)
                    |> (\analyses -> ( List.map .tagType analyses, (sleepScore (find "alcohol" analyses)).withoutN ))
                    |> Expect.equal ( [ "alcohol", "sauna" ], 2 )
        , describe "report"
            [ test "explains an empty report" <|
                \_ ->
                    Report.render (meta []) []
                        |> String.contains "No tags in this range yet"
                        |> Expect.equal True
            , test "renders an overview and one table per tag, with warnings for few days" <|
                \_ ->
                    let
                        md =
                            Stats.analyze { options | excluded = [ "sick" ] }
                                range
                                (nights [ ( "2026-09-02", 80 ), ( "2026-09-03", 82 ), ( "2026-09-04", 60 ), ( "2026-09-05", 81 ), ( "2026-09-07", 62 ) ])
                                [ tag "alcohol" "2026-09-03", tag "alcohol" "2026-09-06", tag "a|b" "2026-09-03" ]
                                |> Report.render (meta [ "sick" ])
                    in
                    [ "| [[#alcohol]] | 2 ⚠︎ | **-20.0** | – |"
                    , "## alcohol"
                    , "## a b"
                    , "Only 2 tagged days"
                    , "| Sleep score | 61.0 (n=2) | 81.0 (n=3) | **-20.0** |"
                    , "Days tagged sick are left out"
                    ]
                        |> List.filter (\s -> not (String.contains s md))
                        |> Expect.equal []
            , test "orders tags by the size of their sleep score difference" <|
                \_ ->
                    let
                        md =
                            Stats.analyze options range baseNights (tag "nap" "2026-09-08" :: baseTags)
                                |> Report.render (meta [])

                        position name =
                            String.indexes ("| [[#" ++ name ++ "]]") md |> List.head |> Maybe.withDefault -1
                    in
                    -- alcohol about −19, sauna about −18, nap only about +5.
                    ( position "alcohol" < position "sauna", position "sauna" < position "nap" )
                        |> Expect.equal ( True, True )
            , test "fixed rounds like toFixed without negative zero" <|
                \_ ->
                    [ Report.fixed 1 -0.04, Report.fixed 1 2.25, Report.fixed 2 -1.005, Report.fixed 1 -20 ]
                        |> Expect.equal [ "0.0", "2.3", "-1.00", "-20.0" ]
            ]
        ]


meta : List String -> Report.Meta
meta excluded =
    { generated = "2026-10-01 21:30"
    , range = range
    , nights = 10
    , minNights = 8
    , options = { excluded = excluded, baselineTaggedOnly = False, checkInTag = "nothing notable" }
    , notes = []
    }
