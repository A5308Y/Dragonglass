module Calories.CalendarDate exposing
    ( Date(..)
    , add
    , diff
    , fromIso
    , fromPosixUtc
    , now
    , toIso
    , toKey
    , toParts
    , today
    , weekday
    )

{-| A calendar day, with no time of day and no timezone attached.

Internally a count of days since 1970-01-01, which makes "the next day" plain
addition and makes equality and ordering free. Conversion to and from
year/month/day uses Howard Hinnant's civil calendar algorithms, which are exact
for the proleptic Gregorian calendar.

The constructor is exposed only because `Date` travels over the wire, and
Evergreen migrations have to be able to take a `Date` apart and put it back
together across two versions of the type. Treat it as opaque everywhere else:
build dates with `today` and `add`, and read them with `toParts`, `toIso` or
`weekday`.

-}

import Task exposing (Task)
import Time


type Date
    = Date Int


{-| The current day in the _local_ timezone of whoever runs this task, so it
belongs on the frontend — the backend's notion of "now" is UTC.
-}
today : Task x Date
today =
    Task.map2 fromPosix Time.here Time.now


{-| The current local date together with the number of minutes since midnight.
This is enough to stamp an entry with the time the owner saw on their clock,
without attaching a timezone to the calendar date stored for that entry.
-}
now : Task x ( Date, Int )
now =
    Task.map2
        (\zone posix ->
            ( fromPosix zone posix
            , Time.toHour zone posix * 60 + Time.toMinute zone posix
            )
        )
        Time.here
        Time.now


{-| The backend has no owner's local time zone. This UTC conversion is used
only to build a deliberately padded Oura query range; Oura itself decides its
current local day when the automatic request omits `end_date`.
-}
fromPosixUtc : Time.Posix -> Date
fromPosixUtc =
    fromPosix Time.utc


fromPosix : Time.Zone -> Time.Posix -> Date
fromPosix zone posix =
    fromCivil
        (Time.toYear zone posix)
        (monthNumber (Time.toMonth zone posix))
        (Time.toDay zone posix)


add : Int -> Date -> Date
add days (Date n) =
    Date (n + days)


{-| `diff a b` is how many days you must add to `b` to reach `a`.
-}
diff : Date -> Date -> Int
diff (Date a) (Date b) =
    a - b


{-| A `comparable` stand-in for use as a `Dict` key, since `Date` itself is a
custom type. Ordering by key is ordering by date. Not meant to be interpreted
or stored — use `toIso` for anything durable.
-}
toKey : Date -> Int
toKey (Date n) =
    n


{-| 0 is Monday, 6 is Sunday. Day 0 of the epoch, 1970-01-01, was a Thursday.
-}
weekday : Date -> Int
weekday (Date n) =
    modBy 7 (n + 3)


toIso : Date -> String
toIso date =
    let
        parts =
            toParts date
    in
    String.join "-"
        [ pad 4 parts.year, pad 2 parts.month, pad 2 parts.day ]


{-| Parse the canonical `YYYY-MM-DD` form used by the Oura API. Converting the
candidate back to text validates month lengths and leap days without a second
calendar implementation.
-}
fromIso : String -> Maybe Date
fromIso text =
    case String.split "-" text |> List.map String.toInt of
        [ Just year, Just month, Just day ] ->
            let
                candidate =
                    fromCivil year month day
            in
            if toIso candidate == text then
                Just candidate

            else
                Nothing

        _ ->
            Nothing


pad : Int -> Int -> String
pad width n =
    String.padLeft width '0' (String.fromInt n)


monthNumber : Time.Month -> Int
monthNumber month =
    case month of
        Time.Jan ->
            1

        Time.Feb ->
            2

        Time.Mar ->
            3

        Time.Apr ->
            4

        Time.May ->
            5

        Time.Jun ->
            6

        Time.Jul ->
            7

        Time.Aug ->
            8

        Time.Sep ->
            9

        Time.Oct ->
            10

        Time.Nov ->
            11

        Time.Dec ->
            12



-- CIVIL CALENDAR CONVERSION


{-| days\_from\_civil: shift the year to start in March so that the leap day
lands at the end of it, then count whole 400-year eras.
-}
fromCivil : Int -> Int -> Int -> Date
fromCivil year month day =
    let
        y =
            if month <= 2 then
                year - 1

            else
                year

        era =
            (if y >= 0 then
                y

             else
                y - 399
            )
                // 400

        yearOfEra =
            y - era * 400

        shiftedMonth =
            if month > 2 then
                month - 3

            else
                month + 9

        dayOfYear =
            (153 * shiftedMonth + 2) // 5 + day - 1

        dayOfEra =
            yearOfEra * 365 + yearOfEra // 4 - yearOfEra // 100 + dayOfYear
    in
    Date (era * 146097 + dayOfEra - 719468)


{-| civil\_from\_days: the inverse of the above.
-}
toParts : Date -> { year : Int, month : Int, day : Int }
toParts (Date n) =
    let
        z =
            n + 719468

        era =
            (if z >= 0 then
                z

             else
                z - 146096
            )
                // 146097

        dayOfEra =
            z - era * 146097

        yearOfEra =
            (dayOfEra - dayOfEra // 1460 + dayOfEra // 36524 - dayOfEra // 146096) // 365

        dayOfYear =
            dayOfEra - (365 * yearOfEra + yearOfEra // 4 - yearOfEra // 100)

        shiftedMonth =
            (5 * dayOfYear + 2) // 153

        day =
            dayOfYear - (153 * shiftedMonth + 2) // 5 + 1

        month =
            if shiftedMonth < 10 then
                shiftedMonth + 3

            else
                shiftedMonth - 9

        year =
            yearOfEra + era * 400
    in
    { year =
        if month <= 2 then
            year + 1

        else
            year
    , month = month
    , day = day
    }
