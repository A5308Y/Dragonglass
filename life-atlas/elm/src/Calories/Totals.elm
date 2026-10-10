module Calories.Totals exposing
    ( Band
    , allBands
    , bandFor
    , dailyTargetKcal
    , kcalOf
    , netKcal
    , thresholds
    , totalKcal
    )

import Calories.Food as Food
import Calories.Measurements as Measurements
import Calories.Types exposing (Day, Entry)



-- CALORIES


dailyTargetKcal : Float
dailyTargetKcal =
    1500


kcalOf : Entry -> Maybe Float
kcalOf entry =
    Food.byName entry.food
        |> Maybe.map (\food -> food.kcalPer100g * toFloat entry.grams / 100)


totalKcal : List Entry -> Float
totalKcal entries =
    entries
        |> List.filterMap kcalOf
        |> List.sum


{-| What the day actually cost: what was eaten, less what was burned on top of
resting metabolism. This is the number the total, the chart and its bands are
all about — a day can legitimately come out negative.
-}
netKcal : Day -> Float
netKcal day =
    totalKcal day.entries
        - (day.activeCalories
            |> Maybe.map Measurements.activeCaloriesValue
            |> Maybe.withDefault 0
            |> toFloat
          )


{-| The daily bands, best to worst. `upTo` is an exclusive upper bound; the last
band has none, which is what makes `bandFor` total.
-}
type alias Band =
    { upTo : Maybe Float
    , name : String
    , modifier : String
    }


lowBand : Band
lowBand =
    { upTo = Just dailyTargetKcal, name = "under 1500", modifier = "chart__bar--low" }


midBand : Band
midBand =
    { upTo = Just 2000, name = "1500–2000", modifier = "chart__bar--mid" }


highBand : Band
highBand =
    { upTo = Just 2200, name = "2000–2200", modifier = "chart__bar--high" }


overBand : Band
overBand =
    { upTo = Nothing, name = "over 2200", modifier = "chart__bar--over" }


allBands : List Band
allBands =
    [ lowBand, midBand, highBand, overBand ]


bandFor : Float -> Band
bandFor kcal =
    if kcal < dailyTargetKcal then
        lowBand

    else if kcal < 2000 then
        midBand

    else if kcal < 2200 then
        highBand

    else
        overBand


{-| The band boundaries, drawn across the plot. They are what makes the colour
coding readable without colour: a bar's band is also its height against these
lines, which matters because green and red are the one pair a red-green
colourblind reader cannot separate.
-}
thresholds : List Float
thresholds =
    [ 2200, 2000, dailyTargetKcal ]
