module Calories.DateMap exposing
    ( DateMap(..)
    , empty
    , get
    , insert
    , remove
    , update
    )

{-| A dictionary keyed by calendar dates.

The constructor is exposed because values of this type live in Lamdera core
models and Evergreen migrations must be able to reconstruct them. Application
code should use the date-based functions below instead of handling the internal
integer key.

-}

import Calories.CalendarDate as CalendarDate exposing (Date)
import Dict exposing (Dict)


type DateMap value
    = DateMap (Dict Int value)


empty : DateMap value
empty =
    DateMap Dict.empty


get : Date -> DateMap value -> Maybe value
get date (DateMap values) =
    Dict.get (CalendarDate.toKey date) values


insert : Date -> value -> DateMap value -> DateMap value
insert date value (DateMap values) =
    DateMap (Dict.insert (CalendarDate.toKey date) value values)


remove : Date -> DateMap value -> DateMap value
remove date (DateMap values) =
    DateMap (Dict.remove (CalendarDate.toKey date) values)


update : Date -> (Maybe value -> Maybe value) -> DateMap value -> DateMap value
update date alter (DateMap values) =
    DateMap (Dict.update (CalendarDate.toKey date) alter values)
