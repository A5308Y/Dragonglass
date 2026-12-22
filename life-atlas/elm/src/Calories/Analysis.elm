module Calories.Analysis exposing (goalHistoryDays, historyDays, summaryHistoryDays, view, viewRange)

import Calories.CalendarDate as CalendarDate exposing (Date)
import Calories.DateMap as DateMap
import Calories.Format exposing (..)
import Calories.Measurements as Measurements
import Calories.Svg as Svg
import Calories.Totals exposing (..)
import Calories.Types exposing (..)
import Html exposing (Html)
import Html.Attributes as Attr
import Html.Events as Events
import Kit.Ui as Ui


view : Model -> Html Msg
view model =
    Html.div [ Attr.class "analysis" ]
        [ viewHistory model ]



-- HISTORY


{-| How many days the chart covers, today included.
-}
historyDays : Int
historyDays =
    30


{-| The goal summary compares this week with the seven-day period ending four
weeks ago, so it needs five complete seven-day buckets even though the detailed
chart continues to show thirty days.
-}
summaryHistoryDays : Int
summaryHistoryDays =
    35


goalWeeks : Int
goalWeeks =
    26


goalHistoryDays : Int
goalHistoryDays =
    goalWeeks * 7


goalWeight : Float
goalWeight =
    64


goalTolerance : Float
goalTolerance =
    0.5


goalLow : Float
goalLow =
    goalWeight - goalTolerance


goalHigh : Float
goalHigh =
    goalWeight + goalTolerance


type CalorieValue
    = CaloriesLoading
    | NoCaloriesLogged
    | RecordedCalories Float
    | EstimatedCalories Float


{-| One column of the chart. Calorie states are kept distinct so loading, an
empty loaded day, a recorded value and an estimate cannot be confused even when
their numeric values happen to match.
-}
type alias DayTotal =
    { date : Date
    , offset : Int
    , calories : CalorieValue
    , activeKcal : Int
    , hasEntries : Bool

    -- Range responses include empty days, so this flag distinguishes a loaded
    -- day without a weigh-in from history that has not arrived yet.
    , loaded : Bool

    -- Kilograms, and `Nothing` for a day that was not weighed as well as for one
    -- that has not loaded — both draw no point, so they need not be told apart.
    , weight : Maybe Float
    }


{-| Oldest first, so the columns read left to right into today.
-}
history : Int -> Model -> Maybe (List DayTotal)
history dayCount model =
    Maybe.map
        (\today ->
            let
                loadedDays =
                    List.range (1 - dayCount) 0
                        |> List.map (loadedDayTotal model today)

                recordedConsumption =
                    loadedDays
                        |> List.filter .hasEntries
                        |> List.filterMap
                            (\day ->
                                Maybe.map ((+) (toFloat day.activeKcal)) (calorieKcal day.calories)
                            )
                        |> averageWeight
            in
            List.map (estimateEmptyPastDay recordedConsumption) loadedDays
        )
        model.today


loadedDayTotal : Model -> Date -> Int -> DayTotal
loadedDayTotal model today offset =
    let
        date =
            CalendarDate.add offset today

        day =
            DateMap.get date model.days

        hasEntries =
            day
                |> Maybe.map (not << List.isEmpty << .entries)
                |> Maybe.withDefault False

        hasRecordedCalories =
            case day of
                Just loadedDay ->
                    hasEntries || loadedDay.activeCalories /= Nothing

                Nothing ->
                    False
    in
    { date = date
    , offset = offset
    , calories =
        case day of
            Just loadedDay ->
                if hasRecordedCalories then
                    RecordedCalories (netKcal loadedDay)

                else
                    NoCaloriesLogged

            Nothing ->
                CaloriesLoading
    , activeKcal =
        day
            |> Maybe.andThen .activeCalories
            |> Maybe.map Measurements.activeCaloriesValue
            |> Maybe.withDefault 0
    , hasEntries = hasEntries
    , loaded = day /= Nothing
    , weight =
        day
            |> Maybe.andThen .bodyWeight
            |> Maybe.map
                (Measurements.bodyWeightGrams >> toFloat >> (\grams -> grams / 1000))
    }


{-| Estimate food consumption, not net calories: active calories remain a
measurement belonging to the empty day and are subtracted after applying the
average. Today is deliberately left untouched because it is still in progress.
-}
estimateEmptyPastDay : Maybe Float -> DayTotal -> DayTotal
estimateEmptyPastDay averageConsumption day =
    if day.loaded && day.offset < 0 && not day.hasEntries then
        case averageConsumption of
            Just consumption ->
                { day
                    | calories = EstimatedCalories (consumption - toFloat day.activeKcal)
                }

            Nothing ->
                day

    else
        day


calorieKcal : CalorieValue -> Maybe Float
calorieKcal calories =
    case calories of
        RecordedCalories kcal ->
            Just kcal

        EstimatedCalories kcal ->
            Just kcal

        CaloriesLoading ->
            Nothing

        NoCaloriesLogged ->
            Nothing


{-| The top of the plot: the next round 500 above the tallest day, so the
tallest column never runs into the frame. Never below 2500, so the three
threshold lines are always on screen even in a week of light days.
-}
axisMax : List DayTotal -> Float
axisMax days =
    let
        peak =
            days
                |> List.filterMap
                    (\day ->
                        Maybe.map
                            (\kcal -> max 0 kcal + toFloat day.activeKcal)
                            (calorieKcal day.calories)
                    )
                |> List.maximum
                |> Maybe.withDefault 0
    in
    max 2500 (toFloat (ceiling (peak / 500)) * 500)


{-| A seven-day trailing mean, one value per column, over whichever days in that
window were actually weighed.

The mean rather than the raw readings is what the line draws, because day-to-day
weight is mostly water and gut contents: a 1000 kcal surplus is around 130 g of
tissue against a daily swing of a kilogram either way. The raw readings are still
plotted as points, so nothing is hidden — but the trend is the part that has any
relationship to what was eaten.

-}
weightTrend : List DayTotal -> List (Maybe Float)
weightTrend days =
    days
        |> List.indexedMap
            (\index _ ->
                let
                    readings =
                        days
                            |> List.drop (max 0 (index - 6))
                            |> List.take (min 7 (index + 1))
                            |> List.filterMap .weight
                in
                if List.isEmpty readings then
                    Nothing

                else
                    Just (List.sum readings / toFloat (List.length readings))
            )


type alias WeightWeek =
    { start : Date
    , finish : Date
    , endOffset : Int
    , average : Maybe Float
    , readingCount : Int
    , loaded : Bool
    }


{-| Non-overlapping seven-day periods, oldest first. Both history windows are a
multiple of seven, so the latest bucket always ends today and the comparison
bucket ends exactly four weeks earlier.
-}
weightWeeks : List DayTotal -> List WeightWeek
weightWeeks days =
    let
        weekCount =
            List.length days // 7
    in
    List.range 0 (weekCount - 1)
        |> List.filterMap
            (\index ->
                let
                    weekDays =
                        days
                            |> List.drop (index * 7)
                            |> List.take 7

                    weights =
                        List.filterMap .weight weekDays
                in
                case ( List.head weekDays, List.reverse weekDays |> List.head ) of
                    ( Just first, Just last ) ->
                        Just
                            { start = first.date
                            , finish = last.date
                            , endOffset = last.offset
                            , average = averageWeight weights
                            , readingCount = List.length weights
                            , loaded = List.all .loaded weekDays
                            }

                    _ ->
                        Nothing
            )


averageWeight : List Float -> Maybe Float
averageWeight values =
    if List.isEmpty values then
        Nothing

    else
        Just (List.sum values / toFloat (List.length values))


type GoalStatus
    = AboveGoal Float
    | InGoal
    | BelowGoal Float


goalStatus : Float -> GoalStatus
goalStatus value =
    let
        displayed =
            roundTenth value
    in
    if displayed > goalHigh then
        AboveGoal (displayed - goalHigh)

    else if displayed < goalLow then
        BelowGoal (goalLow - displayed)

    else
        InGoal


roundTenth : Float -> Float
roundTenth value =
    toFloat (round (value * 10)) / 10


formatSignedWeight : Float -> String
formatSignedWeight value =
    let
        rounded =
            roundTenth value
    in
    if rounded > 0 then
        "+" ++ formatNumber rounded

    else if rounded < 0 then
        "−" ++ formatNumber (abs rounded)

    else
        "±0"


{-| A personal estimate of the calories burned outside the active calories that
the app subtracts explicitly. Food days are treated as complete, while today is
left out because it is necessarily still in progress.

The calorie side uses every complete food day between the first and last usable
weight-trend point. The weight change is divided by elapsed calendar days, not
food days: a missing log must not make the body appear to have changed weight
faster. Logged days are therefore a sample of the intake over that period.
Trend endpoints must themselves contain a weigh-in, and the first six chart
days are warm-up for the trailing mean; an old reading carried forward through
an otherwise empty week must not lengthen the estimated period.

The uncertainty combines the standard error of those daily net calories with a
0.3 kg allowance for residual water/scale noise after smoothing. A 100 kcal
floor keeps the display honest when unusually uniform entries would otherwise
claim implausible precision.

-}
type alias BasalEstimate =
    { kcal : Float
    , low : Float
    , high : Float
    , usedDays : Int
    }


minimumBasalEstimateDays : Int
minimumBasalEstimateDays =
    7


kcalPerKilogram : Float
kcalPerKilogram =
    7700


basalEstimate : List DayTotal -> Maybe BasalEstimate
basalEstimate days =
    let
        trendPoints =
            List.map2 Tuple.pair days (weightTrend days)
                |> List.indexedMap Tuple.pair
                |> List.filterMap
                    (\( index, ( day, maybeTrend ) ) ->
                        if
                            index
                                >= 6
                                && day.offset
                                < 0
                                && day.weight
                                /= Nothing
                        then
                            Maybe.map (Tuple.pair day) maybeTrend

                        else
                            Nothing
                    )
    in
    case ( List.head trendPoints, List.reverse trendPoints |> List.head ) of
        ( Just ( firstDay, firstWeight ), Just ( lastDay, lastWeight ) ) ->
            let
                elapsedDays =
                    lastDay.offset - firstDay.offset

                completeDays =
                    days
                        |> List.filter
                            (\day ->
                                day.offset
                                    >= firstDay.offset
                                    && day.offset
                                    <= lastDay.offset
                                    && day.offset
                                    < 0
                                    && day.hasEntries
                            )

                netCalories =
                    List.filterMap (calorieKcal << .calories) completeDays

                usedDays =
                    List.length netCalories
            in
            if
                elapsedDays
                    >= minimumBasalEstimateDays
                    - 1
                    && usedDays
                    >= minimumBasalEstimateDays
            then
                let
                    averageNet =
                        List.sum netCalories / toFloat usedDays

                    dailyWeightChange =
                        (lastWeight - firstWeight) / toFloat elapsedDays

                    estimate =
                        averageNet - dailyWeightChange * kcalPerKilogram

                    calorieStandardError =
                        standardDeviation netCalories / sqrt (toFloat usedDays)

                    weightUncertainty =
                        0.3 * kcalPerKilogram / toFloat elapsedDays

                    uncertainty =
                        max 100
                            (sqrt
                                ((1.96 * calorieStandardError)
                                    ^ 2
                                    + weightUncertainty
                                    ^ 2
                                )
                            )
                in
                Just
                    { kcal = estimate
                    , low = max 0 (estimate - uncertainty)
                    , high = estimate + uncertainty
                    , usedDays = usedDays
                    }

            else
                Nothing

        _ ->
            Nothing


standardDeviation : List Float -> Float
standardDeviation values =
    let
        count =
            List.length values
    in
    if count < 2 then
        0

    else
        let
            average =
                List.sum values / toFloat count

            squaredDifferences =
                values
                    |> List.map (\value -> (value - average) ^ 2)
                    |> List.sum
        in
        sqrt (squaredDifferences / toFloat (count - 1))


{-| The vertical extent of a weight panel. Padding keeps points off the frame,
rounding to half-kilograms makes the numbers predictable, and the minimum span
keeps a quiet week from turning ordinary scale noise into a dramatic swing.

The range remains locally zoomed rather than zero-based. The recent chart does
not include the goal here: whether the goal is in or outside the visible window
is communicated separately without flattening the useful variation.

-}
weightRange : List Float -> Maybe ( Float, Float )
weightRange values =
    case ( List.minimum values, List.maximum values ) of
        ( Just low, Just high ) ->
            let
                padding =
                    max 0.3 ((high - low) * 0.15)

                roundedLow =
                    floorTo weightGridStep (low - padding)

                roundedHigh =
                    ceilingTo weightGridStep (high + padding)
            in
            Just (minimumWeightRange roundedLow roundedHigh)

        _ ->
            Nothing


weightGridStep : Float
weightGridStep =
    0.5


minimumWeightSpan : Float
minimumWeightSpan =
    2


floorTo : Float -> Float -> Float
floorTo step value =
    toFloat (floor (value / step)) * step


ceilingTo : Float -> Float -> Float
ceilingTo step value =
    toFloat (ceiling (value / step)) * step


minimumWeightRange : Float -> Float -> ( Float, Float )
minimumWeightRange low high =
    if high - low >= minimumWeightSpan then
        ( low, high )

    else
        let
            missing =
                minimumWeightSpan - (high - low)

            lowerSteps =
                ceiling (missing / 2 / weightGridStep)

            expandedLow =
                low - toFloat lowerSteps * weightGridStep

            expandedHigh =
                expandedLow + minimumWeightSpan
        in
        if expandedHigh < high then
            ( expandedLow + weightGridStep, expandedHigh + weightGridStep )

        else
            ( expandedLow, expandedHigh )


weightGridlines : Float -> Float -> List ( Float, Bool )
weightGridlines low high =
    let
        stepCount =
            round ((high - low) / weightGridStep)
    in
    List.range 0 stepCount
        |> List.map
            (\index ->
                let
                    value =
                        low + toFloat index * weightGridStep

                    endpoint =
                        index == 0 || index == stepCount

                    wholeKilogram =
                        abs (value - toFloat (round value)) < 0.001
                in
                ( value, endpoint || wholeKilogram )
            )


{-| Consecutive runs of measured columns, so the line breaks over a gap instead
of drawing a straight segment across a week nobody stood on the scale.
-}
weightRuns : List (Maybe Float) -> List (List ( Int, Float ))
weightRuns values =
    values
        |> List.indexedMap (\index value -> Maybe.map (Tuple.pair index) value)
        |> List.foldr
            (\point runs ->
                case ( point, runs ) of
                    ( Just p, current :: rest ) ->
                        (p :: current) :: rest

                    ( Just p, [] ) ->
                        [ [ p ] ]

                    ( Nothing, [] ) ->
                        []

                    ( Nothing, current :: _ ) ->
                        if List.isEmpty current then
                            runs

                        else
                            [] :: runs
            )
            []
        |> List.filter (not << List.isEmpty)


{-| Which threshold lines to draw, and which of them get a number in the gutter.

A label is dropped rather than moved when its line falls within 6% of the plot
height of the last labelled one — at a high axis maximum 2000 and 2200 are a few
pixels apart, and two numbers on top of each other say less than one. The band
ranges are in the legend either way, so nothing is lost.

-}
gridlines : Float -> List ( Float, Bool )
gridlines top =
    thresholds
        |> List.filter (\value -> value < top)
        |> List.foldl
            (\value ( lastLabelled, acc ) ->
                let
                    labelled =
                        (lastLabelled - value) / top >= 0.06
                in
                ( if labelled then
                    value

                  else
                    lastLabelled
                , ( value, labelled ) :: acc
                )
            )
            -- Seeded above the plot so the topmost line always gets its label.
            ( top * 2, [] )
        |> Tuple.second
        |> List.reverse


{-| The calorie mean covers recorded food days, estimated past days and today.
Today is included so its in-progress total is reflected from the start of the
day.
-}
averageDays : List DayTotal -> List Float
averageDays days =
    days
        |> List.filterMap
            (\day ->
                case day.calories of
                    EstimatedCalories kcal ->
                        Just kcal

                    RecordedCalories kcal ->
                        if day.hasEntries || day.offset == 0 then
                            Just kcal

                        else
                            Nothing

                    NoCaloriesLogged ->
                        if day.offset == 0 then
                            Just 0

                        else
                            Nothing

                    CaloriesLoading ->
                        Nothing
            )



-- HISTORY VIEW


{-| Recorded net calories use four semantic-heat colours; estimates use their
own striped colour, and active calories are stacked on top in blue. Values are
not labelled per column — thirty columns across a phone leaves no room for a
number that would not collide — so the threshold lines and the readout carry
them.
-}
viewHistory : Model -> Html Msg
viewHistory model =
    case ( history historyDays model, history summaryHistoryDays model ) of
        ( Just days, Just summaryDays ) ->
            Html.section [ Attr.class "chart" ]
                [ viewGoalSummary summaryDays
                , viewBasalEstimate days
                , case model.analysisRange of
                    RecentThirtyDays ->
                        viewRecentHistory model days

                    SixMonthWeight ->
                        viewGoalHistory model
                , viewSelectedComment model
                ]

        _ ->
            Html.text ""


viewGoalSummary : List DayTotal -> Html Msg
viewGoalSummary days =
    let
        target =
            Html.p [ Attr.class "weight-goal__target" ]
                [ Html.text
                    ("Goal range: "
                        ++ formatNumber goalLow
                        ++ "–"
                        ++ formatNumber goalHigh
                        ++ " kg"
                    )
                ]
    in
    Html.section [ Attr.class "weight-goal" ]
        ([ Html.p [ Attr.class "weight-goal__label" ] [ Html.text "Weight goal" ] ]
            ++ (if List.any (not << .loaded) days then
                    [ Html.p [ Attr.class "weight-goal__pending" ]
                        [ Html.text "Loading…" ]
                    , target
                    ]

                else
                    let
                        weeks =
                            weightWeeks days

                        current =
                            List.reverse weeks |> List.head

                        fourWeeksEarlier =
                            List.head weeks
                    in
                    case current |> Maybe.andThen .average of
                        Just currentAverage ->
                            [ Html.strong [ Attr.class "weight-goal__value" ]
                                [ Html.text (goalStatusText currentAverage) ]
                            , Html.p [ Attr.class "weight-goal__trend" ]
                                [ Html.text
                                    ("7-day avg "
                                        ++ formatNumber currentAverage
                                        ++ " kg"
                                        ++ (case fourWeeksEarlier |> Maybe.andThen .average of
                                                Just earlierAverage ->
                                                    " · "
                                                        ++ formatSignedWeight (currentAverage - earlierAverage)
                                                        ++ " kg in 4 weeks"

                                                Nothing ->
                                                    ""
                                           )
                                    )
                                ]
                            , target
                            ]

                        Nothing ->
                            [ Html.p [ Attr.class "weight-goal__pending" ]
                                [ Html.text "No weigh-in in the last 7 days." ]
                            , target
                            ]
               )
        )


viewSelectedComment : Model -> Html Msg
viewSelectedComment model =
    case model.today of
        Just today ->
            let
                date =
                    CalendarDate.add model.dayOffset today
            in
            case DateMap.get date model.days of
                Just day ->
                    if String.isEmpty (String.trim day.comment) then
                        Html.text ""

                    else
                        Html.aside [ Attr.class "analysis-comment" ]
                            [ Html.p [ Attr.class "analysis-comment__label" ]
                                [ Html.text
                                    ("Comment · "
                                        ++ weekdayName (CalendarDate.weekday date)
                                        ++ ", "
                                        ++ formatDayMonth date
                                    )
                                ]
                            , Html.p [ Attr.class "analysis-comment__text" ]
                                [ Html.text day.comment ]
                            ]

                Nothing ->
                    Html.text ""

        Nothing ->
            Html.text ""


goalStatusText : Float -> String
goalStatusText value =
    case goalStatus value of
        AboveGoal remaining ->
            formatNumber remaining ++ " kg to goal range"

        InGoal ->
            "In goal range"

        BelowGoal distance ->
            formatNumber distance ++ " kg below goal range"


{-| The period, which sits in the view's bar.
-}
viewRange : Model -> Html Msg
viewRange model =
    Html.div
        [ Attr.class "atlas-segments atlas-bar-end"
        , Attr.attribute "role" "group"
        , Attr.attribute "aria-labelledby" "analysis-range-name"
        ]
        [ Html.span [ Attr.id "analysis-range-name", Attr.class "atlas-sr-only" ] [ Html.text "Analysis period" ]
        , viewAnalysisRangeButton model.analysisRange RecentThirtyDays "30 days"
        , viewAnalysisRangeButton model.analysisRange SixMonthWeight "6 months"
        ]


viewAnalysisRangeButton : AnalysisRange -> AnalysisRange -> String -> Html Msg
viewAnalysisRangeButton selected target label =
    let
        active =
            selected == target
    in
    Html.button
        [ Attr.type_ "button"
        , Attr.classList [ ( "is-on", active ) ]
        , Attr.attribute "aria-pressed"
            (if active then
                "true"

             else
                "false"
            )
        , Events.onClick (AnalysisRangeSelected target)
        ]
        [ Html.text label ]


viewRecentHistory : Model -> List DayTotal -> Html Msg
viewRecentHistory model days =
    Html.div []
        [ Html.div [ Attr.class "chart__header" ]
            [ Html.h2 [ Attr.class "chart__title" ]
                [ Html.text ("Last " ++ String.fromInt historyDays ++ " days") ]
            , Html.p [ Attr.class "chart__readout" ] [ Html.text (readout model days) ]
            ]
        , if List.all (not << .loaded) days then
            Html.p [ Attr.class "empty" ] [ Html.text "Loading…" ]

          else
            let
                trend =
                    weightTrend days

                scale =
                    weightRange
                        (List.filterMap .weight days ++ List.filterMap identity trend)
            in
            Html.div []
                -- The x-axis belongs to whichever panel is at the bottom, so
                -- the two plots stay adjacent and read straight down by date.
                [ viewPlot model days (scale == Nothing)
                , case scale of
                    Just ( low, high ) ->
                        viewWeightPlot model days trend low high

                    Nothing ->
                        Html.text ""
                , viewLegend
                ]
        ]


viewGoalHistory : Model -> Html Msg
viewGoalHistory model =
    case history goalHistoryDays model of
        Nothing ->
            Html.text ""

        Just days ->
            let
                weeks =
                    weightWeeks days
            in
            Html.div [ Attr.class "weight-history" ]
                [ Html.div [ Attr.class "chart__header" ]
                    [ Html.h2 [ Attr.class "chart__title" ]
                        [ Html.text "Weight history · 6 months" ]
                    , Html.p [ Attr.class "chart__readout" ]
                        [ Html.text (weightHistoryReadout model weeks) ]
                    ]
                , if List.any (not << .loaded) days then
                    Html.p [ Attr.class "empty" ] [ Html.text "Loading…" ]

                  else if List.all (\week -> week.average == Nothing) weeks then
                    Html.p [ Attr.class "empty" ]
                        [ Html.text "No weigh-ins in this period." ]

                  else
                    let
                        values =
                            goalLow :: goalHigh :: List.filterMap .average weeks
                    in
                    case weightRange values of
                        Just ( low, high ) ->
                            viewGoalWeightPlot model weeks low high

                        Nothing ->
                            Html.text ""
                ]


weightHistoryReadout : Model -> List WeightWeek -> String
weightHistoryReadout model weeks =
    case
        model.hoveredOffset
            |> Maybe.andThen
                (\offset ->
                    weeks
                        |> List.filter (\week -> week.endOffset == offset)
                        |> List.head
                )
    of
        Just week ->
            weightWeekLabel week

        Nothing ->
            "Average per 7-day period"


viewBasalEstimate : List DayTotal -> Html Msg
viewBasalEstimate days =
    let
        completeDayCount =
            days
                |> List.filter (\day -> day.offset < 0 && day.hasEntries)
                |> List.length
    in
    Html.section [ Attr.class "basal-estimate" ]
        [ Html.p [ Attr.class "basal-estimate__label" ]
            [ Html.text "Estimated basal burn" ]
        , case basalEstimate days of
            Just estimate ->
                Html.div []
                    [ Html.strong [ Attr.class "basal-estimate__value" ]
                        [ Html.text (formatKcal estimate.kcal ++ " kcal/day") ]
                    , Html.p [ Attr.class "basal-estimate__range" ]
                        [ Html.text
                            ("Uncertainty range: "
                                ++ formatKcal estimate.low
                                ++ "–"
                                ++ formatKcal estimate.high
                                ++ " kcal/day"
                            )
                        ]
                    , Html.p [ Attr.class "basal-estimate__days" ]
                        [ Html.text
                            ("Based on "
                                ++ String.fromInt estimate.usedDays
                                ++ (if estimate.usedDays == 1 then
                                        " complete day."

                                    else
                                        " complete days."
                                   )
                            )
                        ]
                    ]

            Nothing ->
                Html.div []
                    [ Html.p [ Attr.class "basal-estimate__pending" ]
                        [ Html.text
                            ("Not enough data yet: needs at least "
                                ++ String.fromInt minimumBasalEstimateDays
                                ++ " complete days and two weigh-ins spanning at least "
                                ++ String.fromInt minimumBasalEstimateDays
                                ++ " calendar days."
                            )
                        ]
                    , Html.p [ Attr.class "basal-estimate__days" ]
                        [ Html.text
                            ("So far: "
                                ++ String.fromInt completeDayCount
                                ++ (if completeDayCount == 1 then
                                        " complete day."

                                    else
                                        " complete days."
                                   )
                            )
                        ]
                    ]
        ]


{-| The colours are the only thing saying which band a day fell into, which part
was subtracted and which values were estimated, so every treatment has to be
written down somewhere. Note the swatch beside each label rather than the label
itself wearing the colour — `#72bd8c` and `#d69400` are both illegible as text
on this background.
-}
viewLegend : Html Msg
viewLegend =
    Html.ul [ Attr.class "chart__legend" ]
        (List.map viewBandLegendItem allBands
            ++ [ Html.li [ Attr.class "chart__legend-item" ]
                    [ Html.span [ Attr.class "chart__swatch chart__bar--active" ] []
                    , Html.text "active calories (subtracted)"
                    ]
               , Html.li [ Attr.class "chart__legend-item" ]
                    [ Html.span [ Attr.class "chart__swatch chart__bar--estimated" ] []
                    , Html.text "estimated (nothing logged)"
                    ]
               ]
        )


viewBandLegendItem : Band -> Html Msg
viewBandLegendItem band =
    Html.li [ Attr.class "chart__legend-item" ]
        [ Html.span [ Attr.class ("chart__swatch " ++ band.modifier) ] []
        , Html.text band.name
        ]


{-| Doubles as the chart's tooltip. Keeping it in a fixed slot above the plot,
rather than in a bubble that follows the pointer, means it can never be clipped
by the edge of the plot and never covers the columns it describes.
-}
readout : Model -> List DayTotal -> String
readout model days =
    case hoveredDay model days of
        Just day ->
            weekdayName (CalendarDate.weekday day.date)
                ++ ", "
                ++ formatDayMonth day.date
                ++ ": "
                ++ (case day.calories of
                        RecordedCalories kcal ->
                            formatKcal kcal
                                ++ " kcal net"
                                ++ activeKcalReadout day.activeKcal

                        EstimatedCalories kcal ->
                            formatKcal kcal
                                ++ " kcal net (estimated)"
                                ++ activeKcalReadout day.activeKcal

                        NoCaloriesLogged ->
                            "nothing logged"

                        CaloriesLoading ->
                            "…"
                   )
                -- Both panels report into the one readout, so a single hover
                -- gives the pair of numbers the chart is there to compare.
                ++ (case day.weight of
                        Just kg ->
                            " · " ++ formatNumber kg ++ " kg"

                        Nothing ->
                            ""
                   )

        Nothing ->
            case averageDays days of
                [] ->
                    "Nothing logged yet."

                logged ->
                    "Avg "
                        ++ formatKcal (List.sum logged / toFloat (List.length logged))
                        ++ " kcal over "
                        ++ (if List.length logged == 1 then
                                "1 day"

                            else
                                String.fromInt (List.length logged) ++ " days"
                           )


hoveredDay : Model -> List DayTotal -> Maybe DayTotal
hoveredDay model days =
    model.hoveredOffset
        |> Maybe.andThen
            (\offset ->
                days |> List.filter (\day -> day.offset == offset) |> List.head
            )


viewPlot : Model -> List DayTotal -> Bool -> Html Msg
viewPlot model days ticks =
    let
        top =
            axisMax days
    in
    Html.div [ Attr.class "chart__plot" ]
        [ Html.div [ Attr.class "chart__grid" ]
            (List.map (viewGridline top) (gridlines top))
        , Html.ul
            [ Attr.class "chart__columns"

            -- One handler on the container rather than an onMouseLeave per
            -- column, so sliding from one column to the next never blanks the
            -- readout in between.
            , Events.onMouseLeave (DayHovered Nothing)
            ]
            (List.map (viewColumn model top ticks) days)
        ]


viewGridline : Float -> ( Float, Bool ) -> Html Msg
viewGridline top ( value, labelled ) =
    Html.div
        [ Attr.class "chart__gridline"
        , Attr.style "top" (percent (1 - value / top))
        ]
        [ if labelled then
            Html.span [ Attr.class "chart__tick-y" ] [ Html.text (formatKcal value) ]

          else
            Html.text ""
        ]


{-| The hit target is the full height of the column, not just the bar, since a
bar is only a dozen pixels wide and a low one is a few pixels tall.
-}
viewColumn : Model -> Float -> Bool -> DayTotal -> Html Msg
viewColumn model top ticks day =
    let
        selected =
            day.offset == model.dayOffset
    in
    Html.li
        [ Attr.classList
            [ ( "chart__column", True )
            , ( "chart__column--selected", selected )
            ]
        ]
        [ Html.button
            [ Attr.type_ "button"
            , Attr.class "chart__hit"
            , Ui.flat
            , Attr.attribute "aria-current"
                (if selected then
                    "date"

                 else
                    "false"
                )
            , Events.onClick (DayPicked day.offset)
            , Events.onMouseEnter (DayHovered (Just day.offset))

            -- Keyboard focus drives the readout too, so tabbing through the
            -- columns tells the same story as hovering them.
            , Events.onFocus (DayHovered (Just day.offset))
            , Events.onBlur (DayHovered Nothing)
            ]
            [ Ui.srOnly (columnLabel day)
            , case calorieKcal day.calories of
                Just kcal ->
                    let
                        positiveKcal =
                            max 0 kcal

                        activeKcal =
                            toFloat day.activeKcal

                        barKcal =
                            positiveKcal + activeKcal
                    in
                    if barKcal > 0 then
                        Html.span
                            [ Attr.class "chart__bar"
                            , Attr.style "height" (percent (barKcal / top))
                            ]
                            [ if activeKcal > 0 then
                                Html.span
                                    [ Attr.class "chart__bar-segment chart__bar--active"
                                    , Attr.style "height" (percent (activeKcal / barKcal))
                                    ]
                                    []

                              else
                                Html.text ""
                            , if positiveKcal > 0 then
                                Html.span
                                    [ Attr.class
                                        ("chart__bar-segment "
                                            ++ (case day.calories of
                                                    EstimatedCalories _ ->
                                                        "chart__bar--estimated"

                                                    _ ->
                                                        (bandFor kcal).modifier
                                               )
                                        )
                                    , Attr.style "height" (percent (positiveKcal / barKcal))
                                    ]
                                    []

                              else
                                Html.text ""
                            ]

                    else
                        Html.text ""

                Nothing ->
                    Html.text ""
            ]
        , viewTickX ticks day
        ]


{-| Every seventh day back from today, which keeps the labels far enough apart
to read at any width the app is used at.
-}
viewTickX : Bool -> DayTotal -> Html Msg
viewTickX ticks day =
    if ticks && modBy 7 day.offset == 0 then
        Html.span [ Attr.class "chart__tick-x" ] [ Html.text (formatDayMonth day.date) ]

    else
        Html.text ""


{-| The second panel. A line rather than bars, on its own scale rather than a
second axis over the calories: two scales on one plot would let the choice of
range decide whether the two look related, which is the one question the panel
exists to answer.
-}
viewWeightPlot : Model -> List DayTotal -> List (Maybe Float) -> Float -> Float -> Html Msg
viewWeightPlot model days trend low high =
    Html.div [ Attr.class "weight" ]
        [ Html.p [ Attr.class "weight__label" ] [ Html.text "Weight (kg)" ]
        , Html.div [ Attr.class "chart__plot chart__plot--weight" ]
            [ Html.div [ Attr.class "chart__grid" ]
                (List.map (viewWeightGridline low high) (weightGridlines low high))
            , viewGoalZone low high
            , Html.ul
                [ Attr.class "chart__columns chart__columns--weight"
                , Events.onMouseLeave (DayHovered Nothing)
                ]
                (List.map (viewWeightColumn model low high) days)

            -- Paint the trend after the selectable columns so their background
            -- cannot hide it. The SVG ignores pointer events, leaving the
            -- column buttons underneath clickable.
            , viewWeightLine (List.length days) low high trend
            , viewGoalEdge low high
            ]
        ]


viewWeightGridline : Float -> Float -> ( Float, Bool ) -> Html Msg
viewWeightGridline low high ( value, labelled ) =
    Html.div
        [ Attr.classList
            [ ( "chart__gridline", True )
            , ( "chart__gridline--minor", not labelled )
            ]
        , Attr.style "top" (percent ((high - value) / (high - low)))
        ]
        [ if labelled then
            Html.span [ Attr.class "chart__tick-y" ] [ Html.text (formatNumber value) ]

          else
            Html.text ""
        ]


viewGoalZone : Float -> Float -> Html Msg
viewGoalZone low high =
    let
        visibleLow =
            max low goalLow

        visibleHigh =
            min high goalHigh
    in
    if visibleLow <= visibleHigh then
        Html.div
            [ Attr.class "weight__goal-zone"
            , Attr.style "top" (percent ((high - visibleHigh) / (high - low)))
            , Attr.style "height" (percent ((visibleHigh - visibleLow) / (high - low)))
            , Attr.attribute "aria-hidden" "true"
            ]
            [ Html.span [ Attr.class "weight__goal-zone-label" ] [ Html.text "Goal range" ] ]

    else
        Html.text ""


viewGoalEdge : Float -> Float -> Html Msg
viewGoalEdge low high =
    if goalHigh < low then
        Html.span
            [ Attr.class "weight__goal-edge weight__goal-edge--below"
            , Attr.attribute "aria-hidden" "true"
            ]
            [ Html.text
                ("Goal "
                    ++ formatNumber goalLow
                    ++ "–"
                    ++ formatNumber goalHigh
                    ++ " kg ↓"
                )
            ]

    else if goalLow > high then
        Html.span
            [ Attr.class "weight__goal-edge weight__goal-edge--above"
            , Attr.attribute "aria-hidden" "true"
            ]
            [ Html.text
                ("Goal "
                    ++ formatNumber goalLow
                    ++ "–"
                    ++ formatNumber goalHigh
                    ++ " kg ↑"
                )
            ]

    else
        Html.text ""


viewGoalWeightPlot : Model -> List WeightWeek -> Float -> Float -> Html Msg
viewGoalWeightPlot model weeks low high =
    Html.div [ Attr.class "chart__plot chart__plot--weight-history" ]
        [ Html.div [ Attr.class "chart__grid" ]
            (List.map (viewWeightGridline low high) (weightGridlines low high))
        , viewGoalZone low high
        , Html.ul
            [ Attr.class "chart__columns chart__columns--weight chart__columns--weeks"
            , Events.onMouseLeave (DayHovered Nothing)
            ]
            (weeks
                |> List.indexedMap (viewWeightWeek model (List.length weeks) low high)
            )
        , viewWeightLine (List.length weeks) low high (List.map .average weeks)
        ]


viewWeightWeek : Model -> Int -> Float -> Float -> Int -> WeightWeek -> Html Msg
viewWeightWeek model count low high index week =
    let
        interactiveAttributes =
            case week.average of
                Just _ ->
                    [ Attr.attribute "tabindex" "0"
                    , Events.onMouseEnter (DayHovered (Just week.endOffset))
                    , Events.onFocus (DayHovered (Just week.endOffset))
                    , Events.onBlur (DayHovered Nothing)
                    ]

                Nothing ->
                    [ Attr.attribute "aria-hidden" "true" ]
    in
    Html.li
        ([ Attr.classList
            [ ( "chart__column", True )
            , ( "chart__column--week", True )
            , ( "chart__column--hovered", model.hoveredOffset == Just week.endOffset )
            ]
         ]
            ++ interactiveAttributes
        )
        [ case week.average of
            Just _ ->
                Ui.srOnly (weightWeekLabel week)

            Nothing ->
                Html.text ""
        , case week.average of
            Just kg ->
                Html.span
                    [ Attr.class "weight__dot weight__dot--week"
                    , Attr.style "top" (percent ((high - kg) / (high - low)))
                    ]
                    []

            Nothing ->
                Html.text ""
        , viewWeightWeekTick count index week
        ]


viewWeightWeekTick : Int -> Int -> WeightWeek -> Html Msg
viewWeightWeekTick count index week =
    if modBy 5 (count - 1 - index) == 0 then
        Html.span [ Attr.class "chart__tick-x" ]
            [ Html.text (formatDayMonth week.finish) ]

    else
        Html.text ""


weightWeekLabel : WeightWeek -> String
weightWeekLabel week =
    formatDayMonth week.start
        ++ "–"
        ++ formatDayMonth week.finish
        ++ ": "
        ++ (case week.average of
                Just value ->
                    "avg "
                        ++ formatNumber value
                        ++ " kg from "
                        ++ String.fromInt week.readingCount
                        ++ (if week.readingCount == 1 then
                                " weigh-in"

                            else
                                " weigh-ins"
                           )

                Nothing ->
                    "no weigh-in"
           )


{-| Drawn in a 0-100 box stretched to the plot, so every coordinate can be
worked out here in fractions and the browser does the fitting. The stroke is
told not to stretch with it.
-}
viewWeightLine : Int -> Float -> Float -> List (Maybe Float) -> Html Msg
viewWeightLine count low high trend =
    Svg.node "svg"
        -- `Attr.class` assigns the className *property*, which on an SVG
        -- element is a read-only SVGAnimatedString — it throws, and takes the
        -- whole render down with it. Class has to go on as an attribute here.
        [ Attr.attribute "class" "weight__line"
        , Attr.attribute "viewBox" "0 0 100 100"
        , Attr.attribute "preserveAspectRatio" "none"
        , Attr.attribute "aria-hidden" "true"
        ]
        (weightRuns trend
            |> List.map
                (\run ->
                    Svg.node "polyline"
                        [ Attr.attribute "points" (String.join " " (List.map (weightPoint count low high) run))
                        , Attr.attribute "vector-effect" "non-scaling-stroke"
                        ]
                        []
                )
        )


{-| Columns are evenly spaced and the gaps between them are equal, so the centre
of column n lands within a pixel of (n + 0.5) / count across — near enough that
the line sits over the bars it belongs to.
-}
weightPoint : Int -> Float -> Float -> ( Int, Float ) -> String
weightPoint count low high ( index, value ) =
    String.fromFloat ((toFloat index + 0.5) / toFloat count * 100)
        ++ ","
        ++ String.fromFloat ((high - value) / (high - low) * 100)


viewWeightColumn : Model -> Float -> Float -> DayTotal -> Html Msg
viewWeightColumn model low high day =
    let
        selected =
            day.offset == model.dayOffset
    in
    Html.li
        [ Attr.classList
            [ ( "chart__column", True )
            , ( "chart__column--selected", selected )

            -- Driven by the model rather than by :hover, so pointing at a
            -- calorie column lights up the same day down here.
            , ( "chart__column--hovered", model.hoveredOffset == Just day.offset )
            ]
        ]
        [ Html.button
            [ Attr.type_ "button"
            , Attr.class "chart__hit"
            , Ui.flat
            , Attr.attribute "aria-current"
                (if selected then
                    "date"

                 else
                    "false"
                )
            , Events.onClick (DayPicked day.offset)
            , Events.onMouseEnter (DayHovered (Just day.offset))
            , Events.onFocus (DayHovered (Just day.offset))
            , Events.onBlur (DayHovered Nothing)
            ]
            [ Ui.srOnly (columnLabel day)
            , case day.weight of
                Just kg ->
                    Html.span
                        [ Attr.class "weight__dot"
                        , Attr.style "top" (percent ((high - kg) / (high - low)))
                        ]
                        []

                Nothing ->
                    Html.text ""
            ]
        , viewTickX True day
        ]


{-| Every column carries its own date, net value, active value and band, so a
screen reader gets the whole table without one being drawn on screen. The band
is spelled out rather than left to be inferred from the number, since the colour
that carries it on screen is not available here.
-}
columnLabel : DayTotal -> String
columnLabel day =
    formatDate day.date
        ++ ", "
        ++ (case day.calories of
                RecordedCalories kcal ->
                    formatKcal kcal
                        ++ " kcal net"
                        ++ activeKcalLabel day.activeKcal
                        ++ ", "
                        ++ (bandFor kcal).name

                EstimatedCalories kcal ->
                    formatKcal kcal
                        ++ " kcal net, estimated from the average"
                        ++ activeKcalLabel day.activeKcal

                NoCaloriesLogged ->
                    "nothing logged"

                CaloriesLoading ->
                    "loading"
           )
        ++ (case day.weight of
                Just kg ->
                    ", " ++ formatNumber kg ++ " kg"

                Nothing ->
                    ""
           )


activeKcalReadout : Int -> String
activeKcalReadout activeKcal =
    if activeKcal > 0 then
        " (−" ++ String.fromInt activeKcal ++ " active)"

    else
        ""


activeKcalLabel : Int -> String
activeKcalLabel activeKcal =
    if activeKcal > 0 then
        ", " ++ String.fromInt activeKcal ++ " active kcal subtracted"

    else
        ""


percent : Float -> String
percent fraction =
    String.fromFloat (toFloat (round (fraction * 10000)) / 100) ++ "%"
