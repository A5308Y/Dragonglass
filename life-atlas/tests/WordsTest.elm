module WordsTest exposing (suite)

import Atlas.Words as Words
import Dict
import Expect
import Test exposing (Test, describe, test)


suite : Test
suite =
    describe "The word cloud"
        [ test "starts with the common words, all the same size" <|
            \_ ->
                Words.cloud Dict.empty []
                    |> Expect.equal (List.map (\word -> { word = word, size = 1 }) Words.common)
        , test "a word grows the more often it was picked, one step at a time" <|
            \_ ->
                let
                    sizes used =
                        Words.cloud (Dict.fromList used) []
                            |> List.filter (\entry -> List.member entry.word [ "stolz", "ruhig", "gestresst" ])
                            |> List.map (\entry -> ( entry.word, entry.size ))
                in
                ( sizes [ ( "ruhig", 1 ) ], sizes [ ( "gestresst", 9 ), ( "ruhig", 4 ), ( "stolz", 1 ) ] )
                    |> Expect.equal
                        ( [ ( "stolz", 1 ), ( "ruhig", 2 ), ( "gestresst", 1 ) ]
                        , [ ( "stolz", 2 ), ( "ruhig", 3 ), ( "gestresst", 4 ) ]
                        )
        , test "own words follow in alphabetical order, without the star's" <|
            \_ ->
                Words.cloud (Dict.fromList [ ( "wach", 2 ), ( "albern", 1 ), ( "angst", 5 ), ( "gleichgültigkeit", 1 ) ]) [ "müde", "ruhig", "wach", "freude" ]
                    |> List.map .word
                    |> List.drop (List.length Words.common)
                    |> Expect.equal [ "albern", "müde", "wach" ]
        , test "only the own words used most stay, and those just picked" <|
            \_ ->
                let
                    used =
                        List.range 10 30 |> List.map (\n -> ( "wort " ++ String.fromInt n, n )) |> Dict.fromList
                in
                Words.cloud used [ "wort 10" ]
                    |> List.map .word
                    |> List.drop (List.length Words.common)
                    |> Expect.equal ("wort 10" :: List.map (\n -> "wort " ++ String.fromInt n) (List.range 19 30))
        ]
