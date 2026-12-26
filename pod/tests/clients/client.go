// The Go client of the secret broker's compatibility matrix (pod/tests/smoke.py): net/http's default
// client, as a developer would use it, with the placeholder from SMOKE_API_KEY in Authorization.
// Usage: go run client.go <host>
package main

import (
	"fmt"
	"io"
	"net/http"
	"os"
)

func main() {
	request, err := http.NewRequest(http.MethodGet, "https://"+os.Args[1]+"/", nil)
	if err != nil {
		fmt.Fprintln(os.Stderr, "go:", err)
		os.Exit(1)
	}
	request.Header.Set("Authorization", "Bearer "+os.Getenv("SMOKE_API_KEY"))
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		fmt.Fprintln(os.Stderr, "go:", err)
		os.Exit(1)
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(response.Body)
	fmt.Println(string(body))
}
