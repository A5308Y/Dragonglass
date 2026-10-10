module Calories.Entry exposing
    ( appendGramsOperator
    , foodInputId
    , gramsInputId
    , highlightedSuggestion
    , parseActive
    , parseWeight
    , suggestions
    , validEnteredAtMinute
    , validate
    , view
    , viewedDate
    )

import Calories.CalendarDate as CalendarDate exposing (Date)
import Calories.Catalog as Catalog exposing (Food, Preset)
import Calories.DateMap as DateMap
import Calories.Format exposing (..)
import Calories.Measurements as Measurements
import Calories.Totals exposing (..)
import Calories.Types exposing (..)
import Html exposing (Html)
import Html.Attributes as Attr
import Html.Events as Events
import Json.Decode as Decode


gramsInputId : String
gramsInputId =
    "grams-input"


foodInputId : String
foodInputId =
    "food-input"


activeInputId : String
activeInputId =
    "active-input"


weightInputId : String
weightInputId =
    "weight-input"


commentInputId : String
commentInputId =
    "comment-input"


presetInputId : String
presetInputId =
    "preset-input"



-- FORM STATE


suggestions : Model -> List Food
suggestions model =
    Catalog.searchFoods model.catalog model.foodInput


highlightedSuggestion : Model -> Maybe Food
highlightedSuggestion model =
    suggestions model
        |> List.drop model.highlighted
        |> List.head


{-| Quantities accept a small arithmetic language: addition and subtraction of
products, with the usual multiplication precedence. Both keyboard and printed
operator forms work, so `3*125+80` and `3×125+80` mean the same thing.
For a manual entry, `150×2.38` converts 150 measured grams at 238 kcal per
100 grams into 357 kcal.

The final result is rounded once to whole grams. Commas remain valid decimal
separators, and an expression must evaluate above zero just like the previous
single-number input.

-}
parseGrams : String -> Maybe Int
parseGrams text =
    text
        |> normalizeGramsExpression
        |> parseGramsSum
        |> Maybe.map round
        |> Maybe.andThen
            (\grams ->
                if grams > 0 then
                    Just grams

                else
                    Nothing
            )


normalizeGramsExpression : String -> String
normalizeGramsExpression text =
    text
        |> String.words
        |> String.concat
        |> String.replace "," "."
        |> String.replace "×" "*"
        |> String.replace "x" "*"
        |> String.replace "X" "*"
        |> String.replace "−" "-"


parseGramsSum : String -> Maybe Float
parseGramsSum expression =
    expression
        |> String.replace "-" "+-"
        |> String.split "+"
        |> parseGramsParts parseGramsProduct
        |> Maybe.map List.sum


parseGramsProduct : String -> Maybe Float
parseGramsProduct expression =
    expression
        |> String.split "*"
        |> parseGramsParts String.toFloat
        |> Maybe.map List.product


parseGramsParts : (String -> Maybe Float) -> List String -> Maybe (List Float)
parseGramsParts parsePart =
    List.foldr
        (\part parsed -> Maybe.map2 (\value values -> value :: values) (parsePart part) parsed)
        (Just [])


{-| Operator buttons append to the current expression. If the last character is
already an operator, replace it instead; a mistap should not turn an otherwise
valid expression into `125+×`.
-}
appendGramsOperator : String -> String -> String
appendGramsOperator operator text =
    let
        trimmed =
            String.trimRight text

        lastCharacter =
            String.right 1 trimmed

        operators =
            [ "+", "-", "−", "*", "×", "x", "X" ]
    in
    if trimmed == "" then
        ""

    else if List.member lastCharacter operators then
        String.dropRight 1 trimmed ++ operator

    else
        trimmed ++ operator


{-| Unlike a weight, zero is meaningful here: it is how a figure typed by
mistake gets cleared again, and the backend reads it as "none recorded".
-}
parseActive : String -> Maybe (Maybe Measurements.ActiveCalories)
parseActive text =
    text
        |> String.replace "," "."
        |> String.trim
        |> String.toFloat
        |> Maybe.map round
        |> Maybe.andThen
            (\kcal ->
                if kcal >= 0 then
                    Just (Measurements.activeCalories kcal)

                else
                    Nothing
            )


{-| Kilograms in, whole grams out — a scale reads to a tenth at best, and the
extra digits a float would carry are noise dressed as precision. Zero clears the
day, as with active calories.
-}
parseWeight : String -> Maybe (Maybe Measurements.BodyWeight)
parseWeight text =
    text
        |> String.replace "," "."
        |> String.trim
        |> String.toFloat
        |> Maybe.map (\kg -> round (kg * 1000))
        |> Maybe.andThen
            (\grams ->
                if grams >= 0 then
                    Just (Measurements.bodyWeight grams)

                else
                    Nothing
            )


{-| An entry is only valid for a food that is in the foods file. The date is
not part of this — it is stamped from the clock at submit time.
-}
validate : Model -> Maybe { food : String, grams : Int }
validate model =
    Maybe.map2 (\food grams -> { food = food.name, grams = grams })
        (Catalog.food model.catalog model.foodInput)
        (parseGrams model.gramsInput)


viewedDate : Model -> Maybe Date
viewedDate model =
    Maybe.map (CalendarDate.add model.dayOffset) model.today


{-| `Nothing` while the day is still in flight, as opposed to a loaded day that
simply has nothing recorded.
-}
dayOn : Date -> Model -> Maybe Day
dayOn date model =
    DateMap.get date model.days


view : Model -> Html Msg
view =
    viewOwnerApp


viewOwnerApp : Model -> Html Msg
viewOwnerApp model =
    Html.div []
        [ case viewedDate model of
            Nothing ->
                Html.p [ Attr.class "empty" ] [ Html.text "Loading…" ]

            Just date ->
                let
                    day =
                        dayOn date model

                    dailyInputs =
                        [ viewActive model day, viewWeight model day ]
                in
                Html.div []
                    [ viewDayNav model date
                    , viewCalorieStatus model day
                    , Html.div
                        [ Attr.class "day-inputs" ]
                        dailyInputs
                    , Html.div [ Attr.class "entry-forms" ]
                        [ viewForm model day
                        , viewPresetPicker model
                        ]
                    , viewFavorites model
                    , case day of
                        Nothing ->
                            Html.p [ Attr.class "empty" ] [ Html.text "Loading…" ]

                        Just loaded ->
                            Html.div []
                                [ viewDay loaded
                                , viewComment model loaded
                                ]
                    ]
        ]


viewDayNav : Model -> Date -> Html Msg
viewDayNav model date =
    Html.nav [ Attr.class "day-nav" ]
        [ Html.button
            [ Attr.type_ "button"
            , Attr.class "day-nav__arrow"
            , Attr.attribute "aria-label" "Previous day"
            , Events.onClick (DayShifted -1)
            ]
            [ Html.text "<" ]
        , Html.div [ Attr.class "day-nav__label" ]
            [ Html.strong [] [ Html.text (entryDateLabel model date) ]

            -- The arrows are a day at a time, which is a long way back from a
            -- fortnight ago.
            , if model.dayOffset < 0 then
                Html.button
                    [ Attr.type_ "button"
                    , Attr.class "link day-nav__today"
                    , Events.onClick TodayViewed
                    ]
                    [ Html.text "Back to today" ]

              else
                Html.text ""
            ]
        , Html.button
            [ Attr.type_ "button"
            , Attr.class "day-nav__arrow"
            , Attr.attribute "aria-label" "Next day"
            , Attr.disabled (model.dayOffset >= 0)
            , Events.onClick (DayShifted 1)
            ]
            [ Html.text ">" ]
        ]


entryDateLabel : Model -> Date -> String
entryDateLabel model date =
    let
        relative =
            if model.dayOffset == 0 then
                "Today · "

            else if model.dayOffset == -1 then
                "Yesterday · "

            else
                ""

        dateYear =
            (CalendarDate.toParts date).year

        year =
            case model.today of
                Just today ->
                    if (CalendarDate.toParts today).year == dateYear then
                        ""

                    else
                        " " ++ String.fromInt dateYear

                Nothing ->
                    " " ++ String.fromInt dateYear
    in
    relative
        ++ weekdayShortName (CalendarDate.weekday date)
        ++ ", "
        ++ formatShortDayMonth date
        ++ year


viewForm : Model -> Maybe Day -> Html Msg
viewForm model _ =
    let
        preview =
            entryPreviewKcal model

        manualEntrySelected =
            Catalog.food model.catalog model.foodInput
                |> Maybe.map Catalog.isManual
                |> Maybe.withDefault False

        submitLabel =
            case preview of
                Just kcal ->
                    "+ " ++ formatKcal kcal ++ " kcal"

                Nothing ->
                    "Add"
    in
    Html.form [ Attr.class "entry-form", Events.onSubmit FormSubmitted ]
        [ Html.div [ Attr.class "field field--food" ]
            [ Html.label [ Attr.for foodInputId ] [ Html.text "Food" ]
            , viewFoodInput model
            ]
        , Html.div [ Attr.class "field field--grams" ]
            [ Html.label [ Attr.for gramsInputId ]
                [ Html.text
                    (if manualEntrySelected then
                        "Calories (g × kcal/g)"

                     else
                        "Amount (g)"
                    )
                ]
            , Html.input
                [ Attr.id gramsInputId
                , Attr.type_ "text"
                , Attr.attribute "inputmode" "decimal"
                , Attr.autocomplete False
                , Attr.placeholder
                    (if manualEntrySelected then
                        "e.g. 150×2.38"

                     else
                        "e.g. 3×15+20"
                    )
                , Attr.value model.gramsInput
                , Events.onInput GramsInputChanged
                ]
                []
            ]
        , Html.button
            [ Attr.type_ "submit"
            , Attr.class "entry-form__submit"
            , Attr.disabled (preview == Nothing)
            , Attr.attribute "aria-label"
                (case preview of
                    Just kcal ->
                        "Add " ++ formatKcal kcal ++ " kilocalories"

                    Nothing ->
                        "Add entry"
                )
            ]
            [ Html.text submitLabel ]
        , viewGramsOperators
        ]


viewGramsOperators : Html Msg
viewGramsOperators =
    Html.div
        [ Attr.class "grams-operators"
        , Attr.attribute "role" "group"
        , Attr.attribute "aria-label" "Arithmetic operators for the amount"
        ]
        [ viewGramsOperator "+" "Plus"
        , viewGramsOperator "−" "Minus"
        , viewGramsOperator "×" "Times"
        ]


viewGramsOperator : String -> String -> Html Msg
viewGramsOperator operator label =
    Html.button
        [ Attr.type_ "button"
        , Attr.class "grams-operators__button"
        , Attr.attribute "aria-label" label

        -- A pointer tap must not dismiss the phone keyboard before the click
        -- appends its operator. Keyboard activation still uses the click.
        , Events.preventDefaultOn "mousedown" (Decode.succeed ( NoOp, True ))
        , Events.onClick (GramsOperatorInserted operator)
        ]
        [ Html.text operator ]


{-| The budget is the day's primary status, so it sits above every entry path
rather than belonging to the manual food form. The intake-minus-activity line
makes the net calculation explicit without repeating it below the entry list.
-}
viewCalorieStatus : Model -> Maybe Day -> Html Msg
viewCalorieStatus _ day =
    case day of
        Nothing ->
            Html.div
                [ Attr.class "calorie-status calorie-status--loading"
                , Attr.attribute "role" "status"
                ]
                [ Html.span [] [ Html.text "Loading daily balance…" ] ]

        Just loaded ->
            let
                activeCalories =
                    loaded.activeCalories
                        |> Maybe.map Measurements.activeCaloriesValue
                        |> Maybe.withDefault 0

                total =
                    netKcal loaded

                eaten =
                    totalKcal loaded.entries

                band =
                    bandFor total

                remaining =
                    dailyTargetKcal - total

                remainingText =
                    if remaining >= 0 then
                        formatKcal remaining ++ " kcal left"

                    else
                        formatKcal -remaining ++ " kcal over target"

                remainingAmount =
                    formatKcal (abs remaining) ++ " kcal"

                calculation =
                    "(" ++ formatKcal eaten ++ " − " ++ String.fromInt activeCalories ++ ")"

                caret =
                    if remaining >= 0 then
                        "▲"

                    else
                        "▼"
            in
            Html.div
                [ Attr.class "calorie-status"
                , Attr.attribute "aria-label"
                    ("Net: "
                        ++ formatKcal total
                        ++ " kilocalories from "
                        ++ formatKcal eaten
                        ++ " kilocalories eaten minus "
                        ++ String.fromInt activeCalories
                        ++ " active kilocalories, "
                        ++ remainingText
                        ++ ", range "
                        ++ band.name
                    )
                ]
                [ Html.strong [ Attr.class "calorie-status__remaining" ]
                    [ Html.span
                        [ Attr.class ("calorie-status__caret " ++ band.modifier)
                        , Attr.attribute "aria-hidden" "true"
                        ]
                        [ Html.text caret ]
                    , Html.text remainingAmount
                    ]
                , Html.div [ Attr.class "calorie-status__details" ]
                    [ Html.span
                        [ Attr.class ("calorie-status__total " ++ band.modifier)
                        , Attr.title ("Calorie range: " ++ band.name)
                        ]
                        [ Html.text (formatKcal total ++ " kcal") ]
                    , Html.span
                        [ Attr.class "calorie-status__calculation"
                        , Attr.title "Intake minus active calories"
                        , Attr.attribute "aria-label"
                            (formatKcal eaten
                                ++ " kilocalories eaten minus "
                                ++ String.fromInt activeCalories
                                ++ " active kilocalories"
                            )
                        ]
                        [ Html.text calculation ]
                    ]
                ]


{-| Setting rather than adding: the figure comes off a watch that counts up
through the day, so entering it again replaces what was there. The current value
is not put back into the field while it is being edited; otherwise the field
follows the value arriving for the viewed day from the backend.
-}
viewActive : Model -> Maybe Day -> Html Msg
viewActive model day =
    case day of
        Just loaded ->
            if loaded.activeFromOura then
                viewOuraActive loaded

            else
                viewActiveInput model day

        Nothing ->
            viewActiveInput model day


{-| Oura's figure for the day, from the imported data. It replaces the value
entered by hand, so there is nothing to edit.
-}
viewOuraActive : Day -> Html Msg
viewOuraActive day =
    let
        kcal =
            day.activeCalories
                |> Maybe.map Measurements.activeCaloriesValue
                |> Maybe.withDefault 0
    in
    Html.div [ Attr.class "daily-form" ]
        [ Html.span [ Attr.class "daily-form__label" ] [ Html.text "Active (kcal)" ]
        , Html.div [ Attr.class "daily-form__control daily-form__control--readonly" ]
            [ Html.span [ Attr.class "daily-form__value" ] [ Html.text (String.fromInt kcal) ]
            , Html.span [ Attr.class "daily-form__source" ] [ Html.text "from Oura" ]
            ]
        ]


viewActiveInput : Model -> Maybe Day -> Html Msg
viewActiveInput model day =
    let
        stored =
            day |> Maybe.andThen .activeCalories

        storedValue =
            stored |> Maybe.map Measurements.activeCaloriesValue |> Maybe.withDefault 0

        text =
            Maybe.withDefault
                (amountText (String.fromInt storedValue) storedValue)
                model.activeInput

        savable =
            not model.activeSaving
                && parseActive text
                /= Nothing
                && parseActive text
                /= Just stored
    in
    Html.form [ Attr.class "daily-form", Events.onSubmit ActiveSubmitted ]
        [ Html.label [ Attr.for activeInputId ] [ Html.text "Active (kcal)" ]
        , Html.div [ Attr.class "daily-form__control" ]
            [ Html.input
                [ Attr.id activeInputId
                , Attr.type_ "text"
                , Attr.attribute "inputmode" "numeric"
                , Attr.autocomplete False
                , Attr.placeholder "e.g. 600"
                , Attr.value text
                , Attr.disabled model.activeSaving
                , Events.onInput ActiveInputChanged
                ]
                []
            , Html.button
                [ Attr.type_ "submit"
                , Attr.classList
                    [ ( "daily-form__submit", True )
                    , ( "daily-form__submit--saving", model.activeSaving )
                    ]
                , Attr.disabled (not savable)
                , Attr.title
                    (if model.activeSaving then
                        "Saving active calories"

                     else
                        "Save active calories"
                    )
                , Attr.attribute "aria-label"
                    (if model.activeSaving then
                        "Saving active calories"

                     else
                        "Save active calories"
                    )
                ]
                [ Html.text
                    (if model.activeSaving then
                        "Saving…"

                     else
                        "Save"
                    )
                ]
            ]
        , savingStatus "active calories" model.activeSaving
        ]


{-| Empty rather than "0" for a day with nothing recorded, so the placeholder
shows through and the field does not look like it already holds an answer.
-}
amountText : String -> Int -> String
amountText rendered stored =
    if stored > 0 then
        rendered

    else
        ""


{-| Weight sits beside the active calories rather than in the entry form: both
are set once for the day rather than added to, and neither belongs to the food
list. Same clearing behaviour, and for the same reason.
-}
viewWeight : Model -> Maybe Day -> Html Msg
viewWeight model day =
    let
        stored =
            day |> Maybe.andThen .bodyWeight

        storedGrams =
            stored |> Maybe.map Measurements.bodyWeightGrams |> Maybe.withDefault 0

        -- Full precision rather than the rounded figure the totals line shows,
        -- so submitting an untouched field cannot quietly round the weight.
        text =
            Maybe.withDefault
                (amountText (String.fromFloat (toFloat storedGrams / 1000)) storedGrams)
                model.weightInput

        savable =
            not model.weightSaving
                && parseWeight text
                /= Nothing
                && parseWeight text
                /= Just stored
    in
    Html.form [ Attr.class "daily-form", Events.onSubmit WeightSubmitted ]
        [ Html.label [ Attr.for weightInputId ] [ Html.text "Weight (kg)" ]
        , Html.div [ Attr.class "daily-form__control" ]
            [ Html.input
                [ Attr.id weightInputId
                , Attr.type_ "text"
                , Attr.attribute "inputmode" "decimal"
                , Attr.autocomplete False
                , Attr.placeholder "e.g. 82.4"
                , Attr.value text
                , Attr.disabled model.weightSaving
                , Events.onInput WeightInputChanged
                ]
                []
            , Html.button
                [ Attr.type_ "submit"
                , Attr.classList
                    [ ( "daily-form__submit", True )
                    , ( "daily-form__submit--saving", model.weightSaving )
                    ]
                , Attr.disabled (not savable)
                , Attr.title
                    (if model.weightSaving then
                        "Saving weight"

                     else
                        "Save weight"
                    )
                , Attr.attribute "aria-label"
                    (if model.weightSaving then
                        "Saving weight"

                     else
                        "Save weight"
                    )
                ]
                [ Html.text
                    (if model.weightSaving then
                        "Saving…"

                     else
                        "Save"
                    )
                ]
            ]
        , savingStatus "weight" model.weightSaving
        ]


savingStatus : String -> Bool -> Html Msg
savingStatus label saving =
    if saving then
        Html.span
            [ Attr.class "visually-hidden", Attr.attribute "role" "status" ]
            [ Html.text ("Saving " ++ label ++ "…") ]

    else
        Html.text ""


viewComment : Model -> Day -> Html Msg
viewComment model day =
    let
        text =
            Maybe.withDefault day.comment model.commentInput

        savable =
            not model.commentSaving
                && model.commentInput
                /= Nothing
                && String.trim text
                /= day.comment
    in
    Html.form [ Attr.class "comment-form", Events.onSubmit CommentSubmitted ]
        [ Html.label [ Attr.for commentInputId ] [ Html.text "Comment" ]
        , Html.textarea
            [ Attr.id commentInputId
            , Attr.rows 4
            , Attr.placeholder "Note for this day"
            , Attr.value text
            , Attr.disabled model.commentSaving
            , Events.onInput CommentInputChanged
            ]
            []
        , Html.div [ Attr.class "comment-form__actions" ]
            [ Html.button
                [ Attr.type_ "submit"
                , Attr.classList
                    [ ( "daily-form__submit", True )
                    , ( "daily-form__submit--saving", model.commentSaving )
                    ]
                , Attr.disabled (not savable)
                ]
                [ Html.text
                    (if model.commentSaving then
                        "Saving…"

                     else
                        "Save"
                    )
                ]
            ]
        , savingStatus "comment" model.commentSaving
        ]


viewPresetPicker : Model -> Html Msg
viewPresetPicker model =
    let
        matches =
            Catalog.searchPresets model.catalog model.presetInput

        selected =
            Catalog.preset model.catalog model.presetInput

        preview =
            selected
                |> Maybe.andThen (presetKcal model)
                |> Maybe.map ((*) (toFloat model.presetMultiplier))

        submitLabel =
            case preview of
                Just kcal ->
                    "+ " ++ formatKcal kcal ++ " kcal"

                Nothing ->
                    "Add"

        open =
            model.presetSuggestionsOpen && not (List.isEmpty matches)
    in
    Html.form [ Attr.class "preset-picker", Events.onSubmit PresetSubmitted ]
        [ Html.div [ Attr.class "field preset-picker__search" ]
            [ Html.label [ Attr.for presetInputId ] [ Html.text "Meal" ]
            , Html.div [ Attr.class "autocomplete" ]
                [ Html.input
                    [ Attr.id presetInputId
                    , Attr.type_ "text"
                    , Attr.autocomplete False
                    , Attr.placeholder "Search…"
                    , Attr.value model.presetInput
                    , Attr.attribute "role" "combobox"
                    , Attr.attribute "aria-expanded"
                        (if open then
                            "true"

                         else
                            "false"
                        )
                    , Attr.attribute "aria-autocomplete" "list"
                    , Events.onInput PresetInputChanged
                    , Events.onFocus PresetSuggestionsOpened
                    , Events.onBlur PresetSuggestionsClosed
                    , Events.preventDefaultOn "keydown" (presetKeyDecoder open)
                    ]
                    []
                , if open then
                    Html.ul
                        [ Attr.class "suggestions", Attr.attribute "role" "listbox" ]
                        (List.indexedMap
                            (viewPresetSuggestion model model.presetHighlighted model.presetMultiplier)
                            matches
                        )

                  else
                    Html.text ""
                ]
            ]
        , viewPresetMultiplier model.presetMultiplier
        , Html.button
            [ Attr.type_ "submit"
            , Attr.class "entry-form__submit preset-picker__submit"
            , Attr.disabled (selected == Nothing)
            , Attr.attribute "aria-label"
                (case preview of
                    Just kcal ->
                        "Add preset, " ++ formatKcal kcal ++ " kilocalories"

                    Nothing ->
                        "Add preset"
                )
            ]
            [ Html.text submitLabel ]
        ]


viewPresetMultiplier : Int -> Html Msg
viewPresetMultiplier multiplier =
    Html.div [ Attr.class "preset-multiplier" ]
        [ Html.span [ Attr.class "preset-multiplier__label" ] [ Html.text "Quantity" ]
        , Html.div [ Attr.class "preset-multiplier__control" ]
            [ Html.button
                [ Attr.type_ "button"
                , Attr.disabled (multiplier <= 1)
                , Attr.attribute "aria-label" "Decrease quantity"
                , Events.onClick (PresetMultiplierChanged -1)
                ]
                [ Html.text "−" ]
            , Html.span
                [ Attr.class "preset-multiplier__value"
                , Attr.attribute "aria-live" "polite"
                ]
                [ Html.text (String.fromInt multiplier ++ "×") ]
            , Html.button
                [ Attr.type_ "button"
                , Attr.disabled (multiplier >= 20)
                , Attr.attribute "aria-label" "Increase quantity"
                , Events.onClick (PresetMultiplierChanged 1)
                ]
                [ Html.text "+" ]
            ]
        ]


viewPresetSuggestion : Model -> Int -> Int -> Int -> Preset -> Html Msg
viewPresetSuggestion model highlighted multiplier index preset =
    Html.li
        [ Attr.classList [ ( "suggestion", True ), ( "suggestion--active", index == highlighted ) ]
        , Attr.attribute "role" "option"
        , Attr.attribute "aria-selected"
            (if index == highlighted then
                "true"

             else
                "false"
            )
        , Attr.title (String.join ", " (List.map itemLabel preset.items))
        , Events.preventDefaultOn "mousedown"
            (Decode.succeed ( PresetSuggestionPicked preset.name, True ))
        ]
        [ Html.span [ Attr.class "suggestion__name" ] [ Html.text preset.name ]
        , Html.span [ Attr.class "suggestion__kcal" ]
            [ Html.text (presetKcalText model multiplier preset) ]
        ]


viewFavorites : Model -> Html Msg
viewFavorites model =
    let
        favorites =
            Catalog.favorites model.catalog
    in
    if List.isEmpty favorites then
        Html.text ""

    else
        Html.section [ Attr.class "favorites" ]
            [ Html.p [ Attr.class "favorites__label" ] [ Html.text "Favorites" ]
            , Html.ul [ Attr.class "presets__list" ] (List.map (viewFavorite model) favorites)
            ]


viewFavorite : Model -> Preset -> Html Msg
viewFavorite model preset =
    Html.li []
        [ Html.button
            [ Attr.type_ "button"
            , Attr.class "preset"
            , Attr.title (String.join ", " (List.map itemLabel preset.items))
            , Events.onClick (PresetPicked preset.name 1)
            ]
            [ Html.span [] [ Html.text preset.name ]
            , Html.span [ Attr.class "preset__kcal" ]
                [ Html.text
                    (case presetKcal model preset of
                        Just kcal ->
                            formatKcal kcal ++ " kcal"

                        Nothing ->
                            "—"
                    )
                ]
            ]
        ]


presetKcalText : Model -> Int -> Preset -> String
presetKcalText model multiplier preset =
    case presetKcal model preset of
        Just kcal ->
            formatKcal (toFloat multiplier * kcal) ++ " kcal"

        Nothing ->
            "—"


itemLabel : Catalog.Item -> String
itemLabel item =
    String.fromInt item.grams ++ " g " ++ item.food


{-| `Nothing` as soon as one item's food is missing from the foods file: a
partial total would be worse than none, since it would look like a real number.
-}
presetKcal : Model -> Preset -> Maybe Float
presetKcal model preset =
    preset.items
        |> List.map (\item -> Catalog.kcalOf model.catalog item.food item.grams)
        |> List.foldr (Maybe.map2 (+)) (Just 0)


viewFoodInput : Model -> Html Msg
viewFoodInput model =
    let
        matches =
            suggestions model

        open =
            model.suggestionsOpen && not (List.isEmpty matches)
    in
    Html.div [ Attr.class "autocomplete" ]
        [ Html.input
            [ Attr.id foodInputId
            , Attr.type_ "text"
            , Attr.autocomplete False
            , Attr.placeholder "Search…"
            , Attr.value model.foodInput
            , Attr.attribute "role" "combobox"
            , Attr.attribute "aria-expanded"
                (if open then
                    "true"

                 else
                    "false"
                )
            , Attr.attribute "aria-autocomplete" "list"
            , Events.onInput FoodInputChanged
            , Events.onFocus SuggestionsOpened
            , Events.onBlur SuggestionsClosed
            , Events.preventDefaultOn "keydown" (keyDecoder open)
            ]
            []
        , if open then
            Html.ul
                [ Attr.class "suggestions", Attr.attribute "role" "listbox" ]
                (List.indexedMap (viewSuggestion model.highlighted) matches)

          else
            Html.text ""
        ]


viewSuggestion : Int -> Int -> Food -> Html Msg
viewSuggestion highlighted index food =
    Html.li
        [ Attr.classList [ ( "suggestion", True ), ( "suggestion--active", index == highlighted ) ]
        , Attr.attribute "role" "option"
        , Attr.attribute "aria-selected"
            (if index == highlighted then
                "true"

             else
                "false"
            )

        -- mousedown rather than click: the input's blur would otherwise close
        -- the list before the click landed.
        , Events.preventDefaultOn "mousedown"
            (Decode.succeed ( SuggestionPicked food.name, True ))
        ]
        [ Html.span [ Attr.class "suggestion__name" ] [ Html.text food.name ]
        , Html.span [ Attr.class "suggestion__kcal" ]
            [ Html.text (formatKcal food.kcalPer100g ++ " kcal / 100 g") ]
        ]


keyDecoder : Bool -> Decode.Decoder ( Msg, Bool )
keyDecoder open =
    Decode.field "key" Decode.string
        |> Decode.map
            (\key ->
                case key of
                    "ArrowDown" ->
                        ( HighlightMoved 1, True )

                    "ArrowUp" ->
                        ( HighlightMoved -1, True )

                    "Enter" ->
                        if open then
                            -- Swallow the Enter so it picks a food instead of
                            -- submitting the form.
                            ( HighlightedPicked, True )

                        else
                            ( NoOp, False )

                    "Escape" ->
                        ( SuggestionsClosed, False )

                    _ ->
                        ( NoOp, False )
            )


presetKeyDecoder : Bool -> Decode.Decoder ( Msg, Bool )
presetKeyDecoder open =
    Decode.field "key" Decode.string
        |> Decode.map
            (\key ->
                case key of
                    "ArrowDown" ->
                        ( PresetHighlightMoved 1, True )

                    "ArrowUp" ->
                        ( PresetHighlightMoved -1, True )

                    "Enter" ->
                        if open then
                            ( PresetHighlightedPicked, True )

                        else
                            ( NoOp, False )

                    "Escape" ->
                        ( PresetSuggestionsClosed, False )

                    _ ->
                        ( NoOp, False )
            )


entryPreviewKcal : Model -> Maybe Float
entryPreviewKcal model =
    case ( Catalog.food model.catalog model.foodInput, parseGrams model.gramsInput ) of
        ( Just food, Just grams ) ->
            Just (food.kcalPer100g * toFloat grams / 100)

        _ ->
            Nothing


viewDay : Day -> Html Msg
viewDay day =
    if List.isEmpty day.entries then
        if day.activeCalories == Nothing then
            Html.p [ Attr.class "empty" ] [ Html.text "No calories logged for this day." ]

        else
            Html.text ""

    else
        Html.section
            [ Attr.class "entries entries--compact" ]
            [ viewEntryHeader
            , Html.ul [] (List.map viewEntry day.entries)
            ]


viewEntryHeader : Html Msg
viewEntryHeader =
    Html.div [ Attr.class "entries__header" ]
        [ Html.span
            [ Attr.class "entries__unit entries__unit--grams"
            , Attr.attribute "aria-hidden" "true"
            ]
            [ Html.text "g" ]
        , Html.span
            [ Attr.class "entries__unit entries__unit--kcal"
            , Attr.attribute "aria-hidden" "true"
            ]
            [ Html.text "kcal" ]
        ]


viewEntry : Entry -> Html Msg
viewEntry entry =
    let
        grams =
            formatEntryGrams entry

        calories =
            kcalOf entry |> Maybe.map formatKcal
    in
    Html.li [ Attr.class "entry" ]
        [ viewEntryTimestamp entry
        , Html.span
            [ Attr.class "entry__food"
            , Attr.title entry.food
            ]
            [ Html.text entry.food ]
        , Html.span
            [ Attr.class "entry__grams"
            , if String.isEmpty grams then
                Attr.attribute "aria-hidden" "true"

              else
                Attr.attribute "aria-label" (grams ++ " grams")
            ]
            [ Html.text grams ]
        , Html.span
            [ Attr.class "entry__kcal"
            , Attr.attribute "aria-label"
                (case calories of
                    Just value ->
                        value ++ " kilocalories"

                    Nothing ->
                        "Calorie value unknown"
                )
            ]
            [ Html.text
                (Maybe.withDefault "—" calories)
            ]
        , Html.button
            [ Attr.type_ "button"
            , Attr.class "entry__delete"
            , Attr.title "Delete entry"
            , Attr.attribute "aria-label" ("Delete “" ++ entry.food ++ "”")
            , Events.onClick (EntryDeleteRequested entry.id)
            ]
            [ Html.text "×" ]
        ]


viewEntryTimestamp : Entry -> Html Msg
viewEntryTimestamp entry =
    case entry.enteredOn of
        Just enteredOn ->
            if enteredOn /= entry.date then
                Html.node "time"
                    [ Attr.class "entry__time"
                    , Attr.attribute "datetime" (CalendarDate.toIso enteredOn)
                    , Attr.title ("Logged on " ++ formatDate enteredOn)
                    ]
                    [ Html.text (formatDayDotMonth enteredOn) ]

            else
                viewEntryTime entry.enteredAtMinute

        Nothing ->
            viewEntryTime entry.enteredAtMinute


viewEntryTime : Maybe Int -> Html Msg
viewEntryTime enteredAtMinute =
    case Maybe.andThen formatEntryMinute enteredAtMinute of
        Just time ->
            Html.node "time"
                [ Attr.class "entry__time"
                , Attr.attribute "datetime" time
                , Attr.title ("Logged at " ++ time)
                ]
                [ Html.text time ]

        Nothing ->
            Html.span [ Attr.class "entry__time" ] []


validEnteredAtMinute : Int -> Maybe Int
validEnteredAtMinute minute =
    if minute >= 0 && minute < 24 * 60 then
        Just minute

    else
        Nothing


formatEntryMinute : Int -> Maybe String
formatEntryMinute minute =
    validEnteredAtMinute minute
        |> Maybe.map
            (\valid ->
                String.padLeft 2 '0' (String.fromInt (valid // 60))
                    ++ ":"
                    ++ String.padLeft 2 '0' (String.fromInt (modBy 60 valid))
            )
