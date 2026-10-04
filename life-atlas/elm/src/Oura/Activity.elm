module Oura.Activity exposing (Level(..), Slot, levelLabel, meanMet, slotAt, slots)

{-| Movement through the day, from Oura's daily\_activity records, separate
from heart rate:

  - `met`: metabolic equivalent per minute (1 = sitting still);
  - `class_5_min`: one activity class per 5 minutes.

Both start at the activity day's beginning, 4:00 local time, given in the
record's `timestamp`.

-}

import Json.Decode as D
import Oura.Store exposing (Record)
import Oura.Zone as Zone


type Level
    = NonWear
    | Rest
    | Inactive
    | Low
    | Medium
    | High


levelLabel : Level -> String
levelLabel level =
    case level of
        NonWear ->
            "Not worn"

        Rest ->
            "Rest"

        Inactive ->
            "Inactive"

        Low ->
            "Low activity"

        Medium ->
            "Medium activity"

        High ->
            "High activity"


{-| Five minutes from `start` (epoch ms), with the mean MET over them.
-}
type alias Slot =
    { start : Int
    , met : Maybe Float
    , level : Maybe Level
    }


slotMs : Int
slotMs =
    5 * 60000


{-| The 5-minute slots of one daily\_activity record.
-}
slots : Record -> List Slot
slots record =
    let
        field name decoder =
            D.decodeValue (D.field name decoder) record |> Result.toMaybe

        start =
            field "timestamp" D.string
                |> Maybe.andThen Zone.isoToMillis

        classes =
            field "class_5_min" D.string |> Maybe.withDefault "" |> String.toList |> List.map levelOf

        mets =
            field "met" (D.map2 Tuple.pair (D.field "interval" D.float) (D.field "items" (D.list D.float)))
                |> Maybe.map (\( interval, items ) -> perSlot (round interval) items)
                |> Maybe.withDefault []

        count =
            max (List.length classes) (List.length mets)
    in
    case start of
        Just from ->
            List.map3 (\i level met -> { start = from + i * slotMs, met = met, level = level })
                (List.range 0 (count - 1))
                (classes ++ List.repeat count Nothing)
                (mets ++ List.repeat count Nothing)

        Nothing ->
            []


levelOf : Char -> Maybe Level
levelOf c =
    case c of
        '0' ->
            Just NonWear

        '1' ->
            Just Rest

        '2' ->
            Just Inactive

        '3' ->
            Just Low

        '4' ->
            Just Medium

        '5' ->
            Just High

        _ ->
            Nothing


{-| MET items at `interval` seconds each, averaged into 5-minute slots.
-}
perSlot : Int -> List Float -> List (Maybe Float)
perSlot interval items =
    let
        size =
            max 1 (300 // max 1 interval)

        go list acc =
            case list of
                [] ->
                    List.reverse acc

                _ ->
                    let
                        group =
                            List.take size list
                    in
                    go (List.drop size list) (meanMet group :: acc)
    in
    go items []


meanMet : List Float -> Maybe Float
meanMet values =
    if List.isEmpty values then
        Nothing

    else
        Just (List.sum values / toFloat (List.length values))


slotAt : List Slot -> Int -> Maybe Slot
slotAt list time =
    list |> List.filter (\s -> s.start <= time && time < s.start + slotMs) |> List.head
