module Atlas.Report exposing (Meta, cell, difference, fixed, interval, render, withN)

{-| Markdown for the tag correlation report.
-}

import Atlas.Day as Day exposing (Range)
import Atlas.Numbers as Numbers
import Atlas.Stats as Stats exposing (Comparison, Options, TagAnalysis)
import Atlas.Summary exposing (Metric)


type alias Meta =
    { generated : String -- "2026-10-01 21:30"
    , range : Range
    , nights : Int
    , minNights : Int
    , options : Options

    -- Explanations of non-tag conditions in the report, e.g. location ones.
    , notes : List String
    }


render : Meta -> List TagAnalysis -> String
render meta analyses =
    let
        intro =
            [ "# Sleep report"
            , ""
            , "Generated "
                ++ meta.generated
                ++ " from "
                ++ String.fromInt meta.nights
                ++ " nights ("
                ++ Day.toString meta.range.start
                ++ " to "
                ++ Day.toString meta.range.end
                ++ "). Regenerate with **Dragonglass GTD: Create sleep report**; this note is overwritten."
            , ""
            , "> [!info] How to read this"
            , "> A tag on a day is compared with the night after it, and in the last column with the night after that."
            , "> **Difference** is the average with the tag minus the average without it. **95% CI** is a rough interval for that difference: if it doesn't include 0, the difference is unlikely to be chance alone, and it is shown in bold. **Effect** is the difference in standard deviations: around 0.2 is small, 0.5 medium, 0.8 large."
            , "> This shows association, not cause. Weekends, illness and travel bunch together with many tags."
            ]
                ++ optionLines meta.options
                ++ List.map (\note -> "> " ++ note) meta.notes
                ++ [ "" ]
    in
    if List.isEmpty analyses then
        String.join "\n" (intro ++ [ "No tags in this range yet. Add some with **Dragonglass GTD: Add tag**.", "" ])

    else
        let
            ranked =
                byImpact meta.minNights analyses
        in
        String.join "\n" (intro ++ overview meta ranked ++ List.concatMap (section meta) ranked)


{-| Largest sleep score difference (next night) first, better or worse alike;
rows without one after those, then by tagged days. Rows with fewer than
`minNights` tagged days (the ⚠︎ ones) come last, sorted the same way.
-}
byImpact : Int -> List TagAnalysis -> List TagAnalysis
byImpact minNights =
    List.sortBy
        (\a ->
            let
                few =
                    if a.taggedDays < minNights then
                        1

                    else
                        0
            in
            case List.filter (\c -> c.metric.key == "sleepScore") a.nextNight |> List.head |> Maybe.andThen .diff of
                Just d ->
                    ( few, ( 0, -(abs d) ), -a.taggedDays )

                Nothing ->
                    ( few, ( 1, 0 ), -a.taggedDays )
        )


optionLines : Options -> List String
optionLines options =
    (if List.isEmpty options.excluded then
        []

     else
        [ "> Days tagged " ++ String.join ", " options.excluded ++ " are left out of the other tags' comparisons." ]
    )
        ++ (if options.baselineTaggedOnly then
                [ "> Only days with at least one tag (including **" ++ options.checkInTag ++ "**) count as days without a tag." ]

            else
                []
           )


overview : Meta -> List TagAnalysis -> List String
overview meta analyses =
    [ "## Overview"
    , ""
    , "Differences for the next night: average with the tag minus average without it. Sorted by the size of the sleep score difference; tags with fewer than " ++ String.fromInt meta.minNights ++ " days (⚠︎) come last."
    , ""
    , "| Tag | Days | Sleep score | Total sleep | Clearest difference |"
    , "|---|---:|---:|---:|---|"
    ]
        ++ List.map
            (\a ->
                "| "
                    ++ String.join " | "
                        [ "[[#" ++ cell a.tagType ++ "]]"
                        , String.fromInt a.taggedDays
                            ++ (if a.taggedDays < meta.minNights then
                                    " ⚠︎"

                                else
                                    ""
                               )
                        , metricDifference "sleepScore" a.nextNight
                        , metricDifference "totalSleep" a.nextNight
                        , strongest a.nextNight
                        ]
                    ++ " |"
            )
            analyses
        ++ [ "" ]


{-| The difference for one metric, bold when clear, "–" without data.
-}
metricDifference : String -> List Comparison -> String
metricDifference key comparisons =
    case List.filter (\c -> c.metric.key == key) comparisons of
        c :: _ ->
            difference c

        [] ->
            "–"


section : Meta -> TagAnalysis -> List String
section meta a =
    [ "## " ++ cell a.tagType, "" ]
        ++ (if a.taggedDays < meta.minNights then
                [ "> [!warning] Only "
                    ++ String.fromInt a.taggedDays
                    ++ " tagged day"
                    ++ (if a.taggedDays == 1 then
                            ""

                        else
                            "s"
                       )
                    ++ ". Treat this as a first impression until there are at least "
                    ++ String.fromInt meta.minNights
                    ++ "."
                , ""
                ]

            else
                []
           )
        ++ [ "| Metric | With tag | Without | Difference | 95% CI | Effect | Night after next |"
           , "|---|---:|---:|---:|---:|---:|---:|"
           ]
        ++ List.map2 row a.nextNight a.nightAfter
        ++ [ "" ]


row : Comparison -> Comparison -> String
row c later =
    let
        label =
            c.metric.label
                ++ (if c.metric.unit == "" || c.metric.unit == "min" then
                        ""

                    else
                        " (" ++ c.metric.unit ++ ")"
                   )
    in
    "| "
        ++ String.join " | "
            [ label
            , withN c.metric c.withMean c.withN
            , withN c.metric c.withoutMean c.withoutN
            , difference c
            , interval c
            , Maybe.map (fixed 2) c.effect |> Maybe.withDefault "–"
            , difference later
            ]
        ++ " |"


{-| The comparison with the largest effect among the clear ones.
-}
strongest : List Comparison -> String
strongest comparisons =
    let
        clear =
            List.filterMap
                (\c ->
                    case ( Stats.isClear c, c.effect, c.diff ) of
                        ( True, Just effect, Just diff ) ->
                            Just ( abs effect, c, diff )

                        _ ->
                            Nothing
                )
                comparisons
    in
    case List.reverse (List.sortBy (\( e, _, _ ) -> e) clear) of
        ( _, best, diff ) :: _ ->
            best.metric.label
                ++ " "
                ++ signedAmount best.metric diff
                ++ (if best.metric.unit == "" || best.metric.unit == "min" then
                        ""

                    else
                        " " ++ best.metric.unit
                   )
                ++ (if (diff > 0) == best.metric.higherIsBetter then
                        " (better)"

                    else
                        " (worse)"
                   )

        [] ->
            "none clear yet"


{-| Tag types are free text; keep them from breaking table cells and links.
-}
cell : String -> String
cell =
    String.map
        (\c ->
            if List.member c [ '|', '[', ']', '#', '^' ] then
                ' '

            else
                c
        )
        >> String.trim


withN : Metric -> Maybe Float -> Int -> String
withN metric value n =
    case value of
        Just v ->
            amount metric v ++ " (n=" ++ String.fromInt n ++ ")"

        Nothing ->
            "–"


difference : Comparison -> String
difference c =
    case c.diff of
        Just d ->
            if Stats.isClear c then
                "**" ++ signedAmount c.metric d ++ "**"

            else
                signedAmount c.metric d

        Nothing ->
            "–"


interval : Comparison -> String
interval c =
    case c.ci of
        Just ( lo, hi ) ->
            signedAmount c.metric lo ++ " … " ++ signedAmount c.metric hi

        Nothing ->
            "–"


{-| Durations in hours and minutes, everything else to one decimal.
-}
amount : Metric -> Float -> String
amount metric value =
    if metric.unit == "min" then
        Numbers.duration value

    else
        fixed 1 value


signedAmount : Metric -> Float -> String
signedAmount metric value =
    if metric.unit == "min" then
        Numbers.signedDuration value

    else
        signed value


signed : Float -> String
signed value =
    let
        text =
            fixed 1 value
    in
    if value > 0 && text /= "0.0" then
        "+" ++ text

    else
        text


{-| Like JavaScript's `toFixed`, without a "-0.0".
-}
fixed : Int -> Float -> String
fixed digits value =
    let
        factor =
            10 ^ digits

        scaled =
            round (abs value * toFloat factor)

        whole =
            String.fromInt (scaled // factor)

        frac =
            String.padLeft digits '0' (String.fromInt (modBy factor scaled))

        sign =
            if value < 0 && scaled /= 0 then
                "-"

            else
                ""
    in
    if digits == 0 then
        sign ++ whole

    else
        sign ++ whole ++ "." ++ frac
