module Oura.Stats exposing
    ( Comparison
    , Options
    , TagAnalysis
    , analyze
    , compare
    , isClear
    , mean
    , variance
    )

{-| Nights after a tagged day vs. nights after untagged days.

A tag on day D is compared with the night Oura files under D+1 (the night
after the activity), and also with D+2 to catch effects that show up later.

-}

import Dict exposing (Dict)
import Oura.Day as Day exposing (Day, Range)
import Oura.Summary as Summary exposing (Metric, NightMetrics)
import Oura.Tags as Tags exposing (Tag)
import Set exposing (Set)


type alias Comparison =
    { metric : Metric
    , withMean : Maybe Float
    , withN : Int
    , withoutMean : Maybe Float
    , withoutN : Int
    , diff : Maybe Float

    -- Approximate 95% interval for the difference (Welch, normal approximation).
    , ci : Maybe ( Float, Float )

    -- Cohen's d with pooled standard deviation.
    , effect : Maybe Float
    }


type alias TagAnalysis =
    { tagType : String
    , taggedDays : Int
    , nextNight : List Comparison
    , nightAfter : List Comparison
    }


type alias Options =
    { -- Days with one of these tags are left out of every other comparison (illness, travel…).
      excluded : List String

    -- Compare only with days that have at least one tag, since untagged days may just be unrecorded.
    , baselineTaggedOnly : Bool
    }


{-| `nights` is keyed by `Day.toInt` of the day Oura files the night under.
Results are sorted by the number of tagged days, most first.
-}
analyze : Options -> Range -> Dict Int NightMetrics -> List Tag -> List TagAnalysis
analyze options range nights tags =
    let
        typesByDay : Dict Int (Set String)
        typesByDay =
            Tags.live tags
                |> List.filter (.day >> Day.inRange range)
                |> List.foldl
                    (\t -> Dict.update (Day.toInt t.day) (Maybe.withDefault Set.empty >> Set.insert t.tagType >> Just))
                    Dict.empty

        excluded =
            Set.fromList options.excluded

        allTypes =
            Dict.values typesByDay |> List.foldl Set.union Set.empty |> Set.toList

        days =
            Day.days range

        analyzeType tagType =
            let
                usable day =
                    case Dict.get (Day.toInt day) typesByDay of
                        Nothing ->
                            not options.baselineTaggedOnly

                        Just dayTypes ->
                            Set.member tagType excluded || Set.isEmpty (Set.intersect dayTypes excluded)

                hasTag day =
                    Dict.get (Day.toInt day) typesByDay |> Maybe.map (Set.member tagType) |> Maybe.withDefault False

                ( tagged, untagged ) =
                    List.filter usable days |> List.partition hasTag

                compareAt lag =
                    List.map
                        (\metric -> compare metric (values nights metric lag tagged) (values nights metric lag untagged))
                        Summary.metrics
            in
            { tagType = tagType
            , taggedDays = List.length tagged
            , nextNight = compareAt 1
            , nightAfter = compareAt 2
            }
    in
    allTypes
        |> List.map analyzeType
        |> List.sortBy (\a -> ( -a.taggedDays, a.tagType ))


values : Dict Int NightMetrics -> Metric -> Int -> List Day -> List Float
values nights metric lag =
    List.filterMap
        (\day ->
            Dict.get (Day.toInt (Day.add lag day)) nights
                |> Maybe.andThen metric.get
                |> Maybe.map toFloat
        )


compare : Metric -> List Float -> List Float -> Comparison
compare metric withValues withoutValues =
    let
        withMean =
            mean withValues

        withoutMean =
            mean withoutValues

        diff =
            Maybe.map2 (-) withMean withoutMean

        n1 =
            toFloat (List.length withValues)

        n2 =
            toFloat (List.length withoutValues)

        spread =
            Maybe.map3
                (\d v1 v2 ->
                    let
                        se =
                            sqrt (v1 / n1 + v2 / n2)

                        pooled =
                            sqrt (((n1 - 1) * v1 + (n2 - 1) * v2) / (n1 + n2 - 2))
                    in
                    ( ( d - 1.96 * se, d + 1.96 * se )
                    , if pooled > 0 then
                        Just (d / pooled)

                      else
                        Nothing
                    )
                )
                diff
                (variance withValues)
                (variance withoutValues)
    in
    { metric = metric
    , withMean = withMean
    , withN = List.length withValues
    , withoutMean = withoutMean
    , withoutN = List.length withoutValues
    , diff = diff
    , ci = Maybe.map Tuple.first spread
    , effect = Maybe.andThen Tuple.second spread
    }


{-| The interval leaves out zero: the difference is unlikely to be chance alone.
-}
isClear : Comparison -> Bool
isClear c =
    case c.ci of
        Just ( lo, hi ) ->
            lo > 0 || hi < 0

        Nothing ->
            False


mean : List Float -> Maybe Float
mean xs =
    if List.isEmpty xs then
        Nothing

    else
        Just (List.sum xs / toFloat (List.length xs))


{-| Sample variance; `Nothing` below two values.
-}
variance : List Float -> Maybe Float
variance xs =
    case ( mean xs, List.length xs >= 2 ) of
        ( Just m, True ) ->
            Just (List.sum (List.map (\x -> (x - m) ^ 2) xs) / toFloat (List.length xs - 1))

        _ ->
            Nothing
