module Calories.Measurements exposing
    ( ActiveCalories(..)
    , BodyWeight(..)
    , DailyMeasurements
    , activeCalories
    , activeCaloriesValue
    , bodyWeight
    , bodyWeightGrams
    , empty
    , setActiveCalories
    , setBodyWeight
    )

{-| Validated daily measurements and their storage operations.

Constructors are exposed for Lamdera/Evergreen serialization. Prefer the smart
constructors in application code so invalid non-positive measurements cannot be
created accidentally.

-}


type ActiveCalories
    = ActiveCalories Int


type BodyWeight
    = BodyWeight Int


type alias DailyMeasurements =
    { activeCalories : Maybe ActiveCalories
    , bodyWeight : Maybe BodyWeight
    }


activeCalories : Int -> Maybe ActiveCalories
activeCalories value =
    if value > 0 then
        Just (ActiveCalories value)

    else
        Nothing


activeCaloriesValue : ActiveCalories -> Int
activeCaloriesValue (ActiveCalories value) =
    value


bodyWeight : Int -> Maybe BodyWeight
bodyWeight grams =
    if grams > 0 then
        Just (BodyWeight grams)

    else
        Nothing


bodyWeightGrams : BodyWeight -> Int
bodyWeightGrams (BodyWeight grams) =
    grams


empty : DailyMeasurements
empty =
    { activeCalories = Nothing, bodyWeight = Nothing }


setActiveCalories : Maybe ActiveCalories -> Maybe DailyMeasurements -> Maybe DailyMeasurements
setActiveCalories value stored =
    let
        current =
            Maybe.withDefault empty stored
    in
    compact { current | activeCalories = value }


setBodyWeight : Maybe BodyWeight -> Maybe DailyMeasurements -> Maybe DailyMeasurements
setBodyWeight value stored =
    let
        current =
            Maybe.withDefault empty stored
    in
    compact { current | bodyWeight = value }


compact : DailyMeasurements -> Maybe DailyMeasurements
compact measurements =
    if measurements.activeCalories == Nothing && measurements.bodyWeight == Nothing then
        Nothing

    else
        Just measurements
